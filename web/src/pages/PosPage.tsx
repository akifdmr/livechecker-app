import { useEffect, useRef, useState } from 'react';
import { posApi } from '../api/pos';
import { useAuthStore } from '../stores/authStore';

let globalPaymentsSdkPromise: Promise<any> | null = null;

declare global {
  interface Window {
    authorizeAcceptResponseHandler?: (response: any) => void;
    Clover?: new (apiAccessKey: string, options?: { merchantId?: string }) => any;
  }
}

function loadGlobalPaymentsSdk() {
  if ((window as any).GlobalPayments) return Promise.resolve((window as any).GlobalPayments);
  if (!globalPaymentsSdkPromise) {
    globalPaymentsSdkPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-global-payments-sdk="true"]');
      const script = existing || document.createElement('script');
      const fail = () => reject(new Error('Global Payments ödeme formu yüklenemedi.'));
      script.addEventListener('load', () => {
        const sdk = (window as any).GlobalPayments;
        sdk ? resolve(sdk) : fail();
      }, { once: true });
      script.addEventListener('error', fail, { once: true });
      if (!existing) {
        script.src = 'https://js.globalpay.com/4.1.21/globalpayments.js';
        script.async = true;
        script.dataset.globalPaymentsSdk = 'true';
        document.head.appendChild(script);
      }
    }).catch((error) => {
      globalPaymentsSdkPromise = null;
      throw error;
    });
  }
  return globalPaymentsSdkPromise;
}

const cloverSdkPromises: Record<string, Promise<any>> = {};

function loadCloverSdk(environment: string) {
  if (window.Clover) return Promise.resolve(window.Clover);
  const mode = environment === 'sandbox' ? 'sandbox' : 'production';
  if (!cloverSdkPromises[mode]) {
    cloverSdkPromises[mode] = new Promise((resolve, reject) => {
      const source = mode === 'sandbox'
        ? 'https://checkout.sandbox.dev.clover.com/sdk.js'
        : 'https://checkout.clover.com/sdk.js';
      const existing = document.querySelector<HTMLScriptElement>(`script[data-clover-sdk="${mode}"]`);
      const script = existing || document.createElement('script');
      const fail = () => reject(new Error('Clover Hosted iFrame yüklenemedi.'));
      script.addEventListener('load', () => window.Clover ? resolve(window.Clover) : fail(), { once: true });
      script.addEventListener('error', fail, { once: true });
      if (!existing) {
        script.src = source;
        script.async = true;
        script.dataset.cloverSdk = mode;
        document.head.appendChild(script);
      }
    }).catch((error) => {
      delete cloverSdkPromises[mode];
      throw error;
    });
  }
  return cloverSdkPromises[mode];
}

function CloverHostedForm({
  providerKey,
  onToken,
}: {
  providerKey: string;
  onToken: (token: string) => void;
}) {
  const [config, setConfig] = useState<{ publicKey: string; merchantId: string; environment: string } | null>(null);
  const [formError, setFormError] = useState('');
  const [ready, setReady] = useState(false);
  const [tokenizing, setTokenizing] = useState(false);
  const onTokenRef = useRef(onToken);
  const cloverInstanceRef = useRef<any>(null);
  onTokenRef.current = onToken;

  useEffect(() => {
    let cancelled = false;
    posApi.cloverHostedConfig(providerKey)
      .then((value) => { if (!cancelled) setConfig(value); })
      .catch((error: any) => { if (!cancelled) setFormError(actionError(error)); });
    return () => { cancelled = true; };
  }, [providerKey]);

  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    const fields: any[] = [];
    (async () => {
      try {
        const Clover = await loadCloverSdk(config.environment);
        if (cancelled) return;
        const clover = new Clover(config.publicKey, { merchantId: config.merchantId });
        cloverInstanceRef.current = clover;
        const elements = clover.elements();
        const styles = { input: { fontSize: '16px', color: '#f9fafb' } };
        const fieldDefinitions = [
          ['CARD_NUMBER', 'number'],
          ['CARD_NAME', 'name'],
          ['CARD_DATE', 'date'],
          ['CARD_CVV', 'cvv'],
          ['CARD_POSTAL_CODE', 'postal'],
          ['CARD_STREET_ADDRESS', 'street'],
        ];
        for (const [type, suffix] of fieldDefinitions) {
          const element = elements.create(type, styles);
          element.mount(`#clover-${providerKey}-${suffix}`);
          fields.push(element);
        }
        if (!cancelled) setReady(true);
      } catch {
        if (!cancelled) setFormError('Clover güvenli ödeme formu kurulamadı. Provider anahtarlarını ve eCommerce ayarını kontrol edin.');
      }
    })();
    return () => {
      cancelled = true;
      cloverInstanceRef.current = null;
      for (const field of fields) {
        try { field.unmount?.(); } catch { /* SDK cleanup is best effort */ }
      }
    };
  }, [config, providerKey]);

  async function tokenize(event: React.FormEvent) {
    event.preventDefault();
    const clover = cloverInstanceRef.current;
    if (!ready || !config || !clover) return;
    setFormError('');
    setTokenizing(true);
    try {
      const result = await clover.createToken();
      const token = result?.token;
      if (result?.errors || typeof token !== 'string' || !/^clv_[A-Za-z0-9]{8,250}$/.test(token)) {
        setFormError('Clover kart bilgilerini doğrulayamadı. Güvenli formdaki alanları kontrol edip tekrar deneyin.');
        return;
      }
      onTokenRef.current(token);
    } catch {
      setFormError('Clover tokenı üretilemedi. Formu kontrol edip tekrar deneyin.');
    } finally {
      setTokenizing(false);
    }
  }

  const fieldId = (suffix: string) => `clover-${providerKey}-${suffix}`;
  return (
    <form onSubmit={tokenize} className="md:col-span-2 space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
      <div className="text-xs font-semibold text-gray-300">Clover Hosted iFrame · {providerKey}</div>
      {formError && <div role="alert" className="text-xs text-red-300">{formError}</div>}
      <div className="grid gap-3 sm:grid-cols-2">
        {[
          ['number', 'Kart numarası'], ['name', 'Kart üzerindeki ad'], ['date', 'Son kullanma tarihi'],
          ['cvv', 'Güvenlik kodu'], ['postal', 'Posta kodu'], ['street', 'Fatura adresi'],
        ].map(([suffix, label]) => <label key={suffix} className="block text-xs text-gray-400">{label}
          <div id={fieldId(suffix)} className="mt-1 min-h-10 rounded border border-white/10 bg-black/30 px-2 py-2" />
        </label>)}
      </div>
      <button type="submit" disabled={!ready || tokenizing} className="rounded bg-accent px-4 py-2 text-sm font-semibold text-black disabled:opacity-50">
        {tokenizing ? 'Clover tokenı alınıyor…' : 'Clover ile güvenli öde'}
      </button>
      {!ready && !formError && <span className="ml-2 text-xs text-gray-500">Clover formu yükleniyor…</span>}
      <p className="text-[11px] text-gray-500">Kart alanları Clover iframe’ında kalır. Uygulamaya yalnızca Clover’ın ürettiği kısa ömürlü kaynak tokenı gönderilir.</p>
    </form>
  );
}

function GlobalPaymentsHostedForm({ onToken }: { onToken: (token: string) => void }) {
  const onTokenRef = useRef(onToken);
  const handledRef = useRef(false);
  const [formError, setFormError] = useState('');
  const [ready, setReady] = useState(false);
  onTokenRef.current = onToken;

  useEffect(() => {
    let cancelled = false;
    let cardForm: any;
    (async () => {
      try {
        const hosted = await posApi.hostedToken();
        const sdk = await loadGlobalPaymentsSdk();
        if (cancelled) return;
        sdk.configure({
          accessToken: hosted.accessToken,
          apiVersion: '2021-03-22',
          env: hosted.environment,
          ...(hosted.accountName ? { accountName: hosted.accountName } : {}),
        });
        cardForm = sdk.creditCard.form('#gp-hosted-card-form', { style: 'gp-default' });
        cardForm.ready(() => { if (!cancelled) setReady(true); });
        cardForm.on('token-success', (response: any) => {
          if (handledRef.current) return;
          // Never inspect or log response.details; only forward the opaque PMT token.
          const paymentReference = response?.paymentReference;
          if (typeof paymentReference !== 'string' || !/^PMT_[A-Za-z0-9_-]{8,245}$/.test(paymentReference)) {
            setFormError('Global Payments geçerli bir ödeme tokenı döndürmedi.');
            return;
          }
          handledRef.current = true;
          onTokenRef.current(paymentReference);
        });
        cardForm.on('token-error', () => {
          setFormError('Kart bilgileri sağlayıcı tarafından doğrulanamadı. Alanları kontrol edip tekrar deneyin.');
        });
      } catch (error: any) {
        if (!cancelled) setFormError(actionError(error));
      }
    })();
    return () => {
      cancelled = true;
      try { cardForm?.destroy?.(); } catch { /* SDK cleanup is best effort */ }
      const target = document.getElementById('gp-hosted-card-form');
      if (target) target.replaceChildren();
    };
  }, []);

  return (
    <div className="md:col-span-2 rounded-lg border border-white/10 bg-black/20 p-3">
      <div className="mb-2 text-xs font-semibold text-gray-300">Global Payments secure card form</div>
      <div id="gp-hosted-card-form" />
      {formError && <div className="mt-2 text-xs text-red-300" role="alert">{formError}</div>}
      {!formError && !ready && <div className="mt-2 text-xs text-gray-500">Sağlayıcı formu yükleniyor…</div>}
      <p className="mt-2 text-[11px] text-gray-500">Kart alanları doğrudan Global Payments tarafından sunulur. Kart numarası ve güvenlik kodu bu uygulama sunucusuna gönderilmez.</p>
    </div>
  );
}

function AuthorizeAcceptForm({
  providerKey,
  onToken,
}: {
  providerKey: string;
  onToken: (opaqueData: { dataDescriptor: string; dataValue: string }) => void;
}) {
  const [config, setConfig] = useState<{ apiLoginId: string; clientKey: string; environment: string } | null>(null);
  const [formError, setFormError] = useState('');
  const [ready, setReady] = useState(false);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    let cancelled = false;
    posApi.authorizeHostedConfig(providerKey)
      .then((value) => { if (!cancelled) setConfig(value); })
      .catch((error: any) => { if (!cancelled) setFormError(actionError(error)); });
    return () => { cancelled = true; };
  }, [providerKey]);

  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    const script = document.createElement('script');
    script.src = config.environment === 'sandbox'
      ? 'https://jstest.authorize.net/v3/AcceptUI.js'
      : 'https://js.authorize.net/v3/AcceptUI.js';
    script.async = true;
    script.onload = () => { if (!cancelled) setReady(true); };
    script.onerror = () => { if (!cancelled) setFormError('Authorize.Net hosted ödeme formu yüklenemedi.'); };
    window.authorizeAcceptResponseHandler = (response: any) => {
      if (response?.messages?.resultCode !== 'Ok') {
        setFormError('Authorize.Net ödeme formu token üretemedi. Alanları kontrol edip tekrar deneyin.');
        return;
      }
      const opaqueData = response?.opaqueData;
      if (opaqueData?.dataDescriptor !== 'COMMON.ACCEPT.INAPP.PAYMENT' ||
          typeof opaqueData?.dataValue !== 'string' ||
          opaqueData.dataValue.length < 8 || opaqueData.dataValue.length > 2048) {
        setFormError('Authorize.Net geçerli bir ödeme tokenı döndürmedi.');
        return;
      }
      onTokenRef.current({
        dataDescriptor: opaqueData.dataDescriptor,
        dataValue: opaqueData.dataValue,
      });
    };
    document.head.appendChild(script);
    return () => {
      cancelled = true;
      script.remove();
      delete window.authorizeAcceptResponseHandler;
    };
  }, [config]);

  return (
    <div className="md:col-span-2 rounded-lg border border-white/10 bg-black/20 p-3">
      <div className="mb-2 text-xs font-semibold text-gray-300">Authorize.Net hosted payment form</div>
      {formError && <div className="mb-2 text-xs text-red-300" role="alert">{formError}</div>}
      <button
        type="button"
        className="AcceptUI rounded bg-accent px-4 py-2 text-sm font-semibold text-black disabled:opacity-50"
        disabled={!config || !ready}
        data-billingAddressOptions='{"show":false,"required":false}'
        data-apiLoginID={config?.apiLoginId || ''}
        data-clientKey={config?.clientKey || ''}
        data-acceptUIFormBtnTxt="Pay securely"
        data-acceptUIFormHeaderTxt="Payment details"
        data-paymentOptions='{"showCreditCard":true,"showBankAccount":false}'
        data-responseHandler="authorizeAcceptResponseHandler"
      >
        {ready ? 'Güvenli ödeme formunu aç' : 'Provider formu yükleniyor…'}
      </button>
      <p className="mt-2 text-[11px] text-gray-500">Kart alanları Authorize.Net tarafından sunulur. Uygulama sunucusuna yalnızca kısa ömürlü opaqueData tokenı gönderilir.</p>
    </div>
  );
}

const operations = [
  { key: 'sale', label: '💰 Sale', permission: 'payments.sale' },
  { key: 'preauth', label: '🔒 Pre-Authorization', permission: 'payments.preauth' },
];

/** Case-insensitive, canceled/cancelled toleranslı */
function transactionStatus(status: string, operation: string) {
  const s = String(status || '').toLowerCase();
  const op = String(operation || '').toLowerCase();

  if (s === 'approved' && op === 'preauth') return 'Provizyon onaylandı · capture bekliyor';
  if (s === 'approved' && op === 'sale')    return 'Satış provider tarafından onaylandı';
  if (s === 'captured')  return 'Capture tamamlandı';
  if (s === 'refunded')  return 'İade tamamlandı';
  if (s === 'voided')    return 'Provizyon iptal edildi';
  if (s === 'declined')  return 'Provider işlemi reddetti';
  if (s === 'pending')   return 'Terminalde kart işlemi bekleniyor';
  if (s === 'requires_action' || s === 'requires_confirmation') return 'Provider doğrulaması gerekiyor';
  if (s === 'processing') return 'Provider işlemi sürdürüyor';
  if (s === 'canceled' || s === 'cancelled') return 'İşlem iptal edildi';
  if (s === 'error')     return 'Provider hatası';
  return status || 'Durum bilinmiyor';
}

function operationLabel(operation: string) {
  const o = String(operation || '').toLowerCase();
  if (o === 'preauth') return 'Provizyon';
  if (o === 'sale')    return 'Satış';
  if (o === 'capture') return 'Capture';
  if (o === 'refund')  return 'İade';
  if (o === 'void')    return 'Void';
  return operation || 'İşlem';
}

function actionError(error: any) {
  const data = error?.response?.data;
  const message = data?.error || error?.message || 'İşlem tamamlanamadı';
  const requestId = data?.requestId || error?.response?.headers?.['x-request-id'];
  return requestId ? `${message} (İstek kaydı: ${requestId})` : message;
}

const isApproved = (s?: string) =>
  ['approved', 'captured', 'refunded'].includes(String(s || '').toLowerCase());
const isPending = (s?: string) =>
  ['pending', 'requires_action', 'requires_confirmation', 'processing'].includes(String(s || '').toLowerCase());

export default function PosPage() {
  const paypalCaptureStartedRef = useRef(false);
  const userId = useAuthStore((state) => state.user?.id);
  const isAdmin = useAuthStore((state) => state.isAdmin)();
  const [providers, setProviders] = useState<any[]>([]);
  const [enrollments, setEnrollments] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [poyntSetup, setPoyntSetup] = useState<any>(null);
  const [poyntSetupBusy, setPoyntSetupBusy] = useState(false);
  const [poyntDeviceId, setPoyntDeviceId] = useState('');
  const [provider, setProvider] = useState('');
  const [enrollmentId, setEnrollmentId] = useState('');
  const [operation, setOperation] = useState('sale');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [orderId, setOrderId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [kurvFirstName, setKurvFirstName] = useState('');
  const [kurvLastName, setKurvLastName] = useState('');
  const [kurvEmail, setKurvEmail] = useState('');
  const [kurvRequest, setKurvRequest] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hostedFormAttempt, setHostedFormAttempt] = useState(0);
  const [actionBusy, setActionBusy] = useState<number | null>(null);
  const [error, setError] = useState('');

  async function load() {
    try {
      const [p, e, t, poynt] = await Promise.all([
        posApi.providers(),
        posApi.enrollments(),
        posApi.transactions(),
        posApi.poyntSetup(),
      ]);
      setProviders(p.providers || []);
      setEnrollments(e.enrollments || []);
      setTransactions(t.transactions || []);
      setPoyntSetup(poynt);
      setPoyntDeviceId(poynt.selectedDeviceId || '');
      if (!provider && p.providers?.length) {
        const initial = p.providers[0];
        setProvider(initial.key);
        if (initial.defaultCurrency) setCurrency(initial.defaultCurrency);
      }
    } catch (e: any) {
      setError(actionError(e));
    }
  }

  useEffect(() => {
    let cancelled = false;
    const refreshProviders = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      try {
        const response = await posApi.providers();
        if (cancelled) return;
        const next = response.providers || [];
        setProviders(next);
        setProvider((current) => next.some((item: any) => item.key === current) ? current : next[0]?.key || '');
      } catch { /* keep the last provider list when the API is temporarily unavailable */ }
    };
    const timer = window.setInterval(() => void refreshProviders(), 5000);
    window.addEventListener('focus', refreshProviders);
    document.addEventListener('visibilitychange', refreshProviders);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshProviders);
      document.removeEventListener('visibilitychange', refreshProviders);
    };
  }, []);

  async function connectPoynt() {
    setPoyntSetupBusy(true);
    setError('');
    try {
      const result = await posApi.poyntAuthorize();
      if (!/^https:\/\/poynt\.net\//i.test(result.authorizationUrl || '')) {
        throw new Error('Poynt yetkilendirme adresi geçersiz.');
      }
      window.location.assign(result.authorizationUrl);
    } catch (e: any) {
      setError(actionError(e));
      setPoyntSetupBusy(false);
    }
  }

  async function savePoyntTerminal() {
    if (!poyntDeviceId) return;
    setPoyntSetupBusy(true);
    setError('');
    try {
      await posApi.poyntSelectTerminal(poyntDeviceId);
      await load();
      setProvider('poynt-terminal');
    } catch (e: any) {
      setError(actionError(e));
    } finally {
      setPoyntSetupBusy(false);
    }
  }
  useEffect(() => {
    load();
    const returnUrl = new URL(window.location.href);
    const paypalOrderId = returnUrl.searchParams.get('token');
    const paypalProviderKey = returnUrl.searchParams.get('providerKey') || 'paypal';
    const paypalPayerId = returnUrl.searchParams.get('PayerID') || undefined;
    const paypalFlow = returnUrl.searchParams.get('paypalFlow');
    const paypalCancelled = returnUrl.searchParams.get('paypalCancelled') === '1';
    if (paypalCancelled) {
      returnUrl.searchParams.delete('token');
      returnUrl.searchParams.delete('providerKey');
      returnUrl.searchParams.delete('paypalFlow');
      returnUrl.searchParams.delete('paypalCancelled');
      window.history.replaceState({}, '', `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`);
      setError('PayPal ödemesi iptal edildi.');
    }
    if (userId && paypalOrderId && !paypalCaptureStartedRef.current) {
      if (paypalFlow === 'nvp' && !paypalPayerId) {
        setError('PayPal dönüşünde PayerID bulunamadı. Ödeme tamamlanmadı.');
        returnUrl.searchParams.delete('token');
        returnUrl.searchParams.delete('providerKey');
        returnUrl.searchParams.delete('paypalFlow');
        window.history.replaceState({}, '', `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`);
        return;
      }
      if (paypalCancelled) return;
      paypalCaptureStartedRef.current = true;
      returnUrl.searchParams.delete('token');
      returnUrl.searchParams.delete('providerKey');
      returnUrl.searchParams.delete('PayerID');
      returnUrl.searchParams.delete('paypalFlow');
      window.history.replaceState({}, '', `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`);
      setBusy(true);
      posApi.paypalCapture(paypalOrderId, paypalProviderKey, paypalPayerId)
        .then((payment) => { setResult(payment); return load(); })
        .catch((e: any) => setError(actionError(e)))
        .finally(() => setBusy(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const selected = enrollments.find((e) => String(e.id) === enrollmentId);
  const providerForCard = selected?.provider || provider;
  const providerInfo = providers.find((p) => p.key === providerForCard);
  const needsHostedCard = providerForCard === 'globalpayments-genius' && !selected;
  const needsPaypalCheckout = providerInfo?.capabilities?.hostedCheckout === true;
  const needsKurvCheckout = providerInfo?.capabilities?.hostedPaymentRequest === true;
  const needsAuthorizeHosted = providerInfo?.type === 'authorize';
  const needsCloverHosted = providerInfo?.type === 'clover' && !selected;

  const visibleOperations = operations.filter((o) => {
    // capabilities yoksa hepsini göster (unknown)
    if (!providerInfo?.capabilities) return true;
    const caps = providerInfo.capabilities;
    if (caps.hostedPaymentRequest === true) return o.key === 'sale';
    if (o.key === 'sale') return caps.sale !== false;
    if (o.key === 'preauth') return caps.preAuthorization !== false;
    return true;
  });

  async function refreshTransaction(id: number) {
    if (actionBusy !== null) return;
    setActionBusy(id);
    setError('');
    try {
      const r = await posApi.refreshTransaction(id);
      setResult(r);
      await load();
    } catch (e: any) {
      setError(actionError(e));
    } finally {
      setActionBusy(null);
    }
  }

  async function submit() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (!selected && !providerInfo?.defaultTerminalId && !needsPaypalCheckout && !needsKurvCheckout && !needsAuthorizeHosted && !needsCloverHosted) {
        throw new Error('Önce enrolled payment method veya terminal seçin');
      }
      if (!amount || Number(amount) <= 0) throw new Error('Tutar girin');

      if (needsPaypalCheckout) {
        const checkout = await posApi.paypalCheckout({ providerKey: providerForCard, amount: Number(amount), currency });
        if (!/^https:\/\//i.test(checkout.checkoutUrl || '')) throw new Error('PayPal onay bağlantısı alınamadı');
        window.location.assign(checkout.checkoutUrl);
        return;
      }

      if (needsKurvCheckout) {
        const checkout = await posApi.kurvPaymentRequest({
          providerKey: providerForCard,
          amount: Number(amount),
          currency,
          customerFirstName: kurvFirstName,
          customerLastName: kurvLastName || undefined,
          email: kurvEmail,
          referenceNumber: orderId || invoiceNumber || undefined,
        });
        if (!/^https:\/\//i.test(checkout.checkoutUrl || '')) throw new Error('Kurv güvenli ödeme bağlantısı alınamadı');
        setKurvRequest({ ...checkout, providerKey: providerForCard });
        setResult({ success: false, pending: true, status: checkout.status || 'pending', provider: providerForCard, transactionId: checkout.transactionId, internalTransactionId: checkout.internalTransactionId, actionRequired: true });
        await load();
        return;
      }

      const r = await posApi.pay({
        operation,
        providerKey: providerForCard,
        enrollmentId: selected ? Number(selected.id) : undefined, // ⭐ number
        paymentMethodId: selected ? undefined : providerInfo?.defaultTerminalId,
        amount: Number(amount),
        currency,
        orderId: orderId || undefined,
        invoiceNumber: invoiceNumber || undefined,
      });
      setResult(r);
      await load();
    } catch (e: any) {
      const data = e.response?.data;
      if (data && (data.reason || data.providerCode || data.provider)) {
        setResult({ ...data, kind: 'payment' });
        try { await load(); } catch { /* ignore */ }
      } else {
        setError(actionError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitHostedToken(token: string) {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (!amount || Number(amount) <= 0) throw new Error('Önce geçerli bir tutar girin');
      const r = await posApi.pay({
        operation,
        providerKey: 'globalpayments-genius',
        paymentMethodId: token,
        amount: Number(amount),
        currency,
        orderId: orderId || undefined,
        invoiceNumber: invoiceNumber || undefined,
      });
      setResult(r);
      await load();
    } catch (e: any) {
      const data = e.data || e.response?.data;
      if (data && (data.reason || data.providerCode || data.provider)) {
        setResult({ ...data, kind: 'payment' });
        try { await load(); } catch { /* ignore */ }
      } else {
        setError(actionError(e));
      }
    } finally {
      setBusy(false);
      setHostedFormAttempt((attempt) => attempt + 1);
    }
  }

  async function submitAuthorizeToken(opaqueData: { dataDescriptor: string; dataValue: string }) {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (!amount || Number(amount) <= 0) throw new Error('Önce geçerli bir tutar girin');
      const payment = await posApi.pay({
        operation,
        providerKey: providerForCard,
        opaqueData,
        amount: Number(amount),
        currency,
        orderId: orderId || undefined,
        invoiceNumber: invoiceNumber || undefined,
      });
      setResult(payment);
      await load();
    } catch (e: any) {
      const data = e.data || e.response?.data;
      if (data && (data.reason || data.providerCode || data.provider)) {
        setResult({ ...data, kind: 'payment' });
        try { await load(); } catch { /* ignore */ }
      } else {
        setError(actionError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitCloverHostedToken(token: string) {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (!amount || Number(amount) <= 0) throw new Error('Önce geçerli bir tutar girin');
      const payment = await posApi.pay({
        operation,
        providerKey: providerForCard,
        paymentMethodId: token,
        amount: Number(amount),
        currency,
        orderId: orderId || undefined,
        invoiceNumber: invoiceNumber || undefined,
      });
      setResult(payment);
      await load();
    } catch (e: any) {
      const data = e.data || e.response?.data;
      if (data && (data.reason || data.providerCode || data.provider)) {
        setResult({ ...data, kind: 'payment' });
        try { await load(); } catch { /* ignore */ }
      } else {
        setError(actionError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function action(id: number, op: string, amount?: number) {
    if (actionBusy !== null) return;
    const label = op === 'capture' ? 'capture' : op === 'void' ? 'void' : 'refund';
    const amountText = amount == null ? '' : ` ($${amount.toFixed(2)})`;
    if (!window.confirm(`${label}${amountText} işlemi #${id} için onaylansın mı?`)) return;
    setActionBusy(id);
    setError('');
    try {
      const r = await posApi.action(id, { operation: op, amount, captureMode: op === 'capture' ? 'FULL_AUTH' : undefined });
      setResult(r);
      await load();
    } catch (e: any) {
      setError(actionError(e));
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">💳 Multi-Provider POS</h1>
        <p className="mt-1 text-sm text-gray-400">
          Tokenlı ödeme yöntemleri, myPOS ePOS ve GoDaddy Poynt terminal ödemelerini buradan başlatın.
        </p>
      </div>

      {isAdmin && poyntSetup?.configured && (
        <section className="rounded-xl border border-sky-400/20 bg-sky-400/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">GoDaddy Poynt kurulumu</h2>
              <p className="mt-1 text-xs text-gray-400">
                {poyntSetup.connected
                  ? `${poyntSetup.businessName || 'Merchant'} · ${poyntSetup.terminals?.length || 0} etkin terminal bulundu.`
                  : 'Merchant yetkisi verin; işletme ve terminal kimlikleri Poynt’tan otomatik alınır.'}
              </p>
            </div>
            <button
              type="button"
              onClick={connectPoynt}
              disabled={poyntSetupBusy}
              className="rounded bg-sky-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {poyntSetupBusy ? 'Bağlanıyor…' : poyntSetup.connected ? 'Merchant yetkisini yenile' : 'GoDaddy’ye bağlan'}
            </button>
          </div>

          {poyntSetup.terminals?.length > 1 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                value={poyntDeviceId}
                onChange={(event) => setPoyntDeviceId(event.target.value)}
                className="min-w-[260px] rounded border border-white/10 bg-black/30 px-3 py-2 text-xs text-white"
              >
                <option value="">Terminal seçin</option>
                {poyntSetup.terminals.map((terminal: any) => (
                  <option key={terminal.deviceId} value={terminal.deviceId}>
                    {terminal.storeName} · {terminal.deviceName}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={savePoyntTerminal}
                disabled={!poyntDeviceId || poyntSetupBusy}
                className="rounded bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Terminali kullan
              </button>
            </div>
          )}

          {poyntSetup.oauthCallbackUrl && (
            <p className="mt-3 break-all text-[11px] text-gray-500">
              Developer Portal OAuth callback: {poyntSetup.oauthCallbackUrl}
            </p>
          )}
          <p className="mt-1 text-[11px] text-gray-500">
            Poynt Cloud App izinleri: Businesses Read ve Cloud Messages Write. Kart bilgileri terminalde kalır.
          </p>
        </section>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_.9fr]">
        {/* --- PAYMENT TERMINAL --- */}
        <section className="rounded-2xl border border-white/10 bg-[#11151d] p-5">
          <div className="flex items-center gap-2 mb-4">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span className="text-sm font-semibold">Payment Terminal</span>
          </div>

          {error && (
            <div className="p-3 mb-3 text-sm text-red-300 border rounded-lg border-red-500/30 bg-red-500/10">
              {error}
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs text-gray-400">
              {isAdmin ? 'Provider' : 'Varsayılan provider'}
              {isAdmin ? <select
                value={provider}
                onChange={(e) => {
                  const key = e.target.value;
                  const next = providers.find((p) => p.key === key);
                  setProvider(key);
                  setEnrollmentId('');
                  if (next?.defaultCurrency) setCurrency(next.defaultCurrency);
                  if (next?.capabilities?.preAuthorization === false) setOperation('sale');
                }}
                className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
              >
                {providers.length === 0 && <option value="">— Yükleniyor… —</option>}
                {[...providers].sort((a, b) => {
                  const action = operation === 'preauth' ? 'preauth' : 'sale';
                  return (a.operationPriorities?.[action] ?? a.priority ?? 100) - (b.operationPriorities?.[action] ?? b.priority ?? 100) || (a.name || a.key).localeCompare(b.name || b.key);
                }).map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name || p.key}
                  </option>
                ))}
              </select> : <div className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md border-white/10 bg-black/30">{providerInfo?.name || 'Yönetici provider ayarı yapmalı'}</div>}
            </label>

            <label className="text-xs text-gray-400">
              Operation
              <select
                value={operation}
                onChange={(e) => setOperation(e.target.value)}
                className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
              >
                {visibleOperations.length === 0 && <option value="sale">💰 Sale</option>}
                {visibleOperations.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            {!needsPaypalCheckout && !needsKurvCheckout && !needsAuthorizeHosted && <label className="text-xs text-gray-400 md:col-span-2">
              Payment method / terminal
              <select
                value={enrollmentId}
                onChange={(e) => setEnrollmentId(e.target.value)}
                className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
              >
                <option value="">
                  {providerInfo?.defaultTerminalId
                    ? `${providerInfo.name || 'Ödeme terminali'} · ${providerInfo.defaultTerminalId}`
                    : needsCloverHosted ? '— Yeni kartı Clover iFrame ile girin —' : '— Seçin —'}
                </option>
                {enrollments
                  .filter((e) => (!provider || e.provider === provider) && providers.find((p) => p.key === e.provider)?.capabilities?.tokenizedPayment === true)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.provider.toUpperCase()} · {e.brand || 'CARD'} •••• {e.last4 || '----'}
                    </option>
                  ))}
              </select>
            </label>}
            {needsPaypalCheckout && <div className="md:col-span-2 rounded border border-white/10 bg-black/20 p-3 text-xs text-gray-300">PayPal hosted checkout açılacak. Alıcı ödemeyi PayPal sayfasında onaylar, ardından POS sonucu otomatik kaydeder.</div>}
            {needsKurvCheckout && <>
              <div className="md:col-span-2 grid gap-3 sm:grid-cols-3">
                <label className="text-xs text-gray-400">Müşteri adı<input required value={kurvFirstName} onChange={(e) => setKurvFirstName(e.target.value)} maxLength={100} className="mt-1 w-full rounded border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
                <label className="text-xs text-gray-400">Müşteri soyadı (isteğe bağlı)<input value={kurvLastName} onChange={(e) => setKurvLastName(e.target.value)} maxLength={100} className="mt-1 w-full rounded border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
                <label className="text-xs text-gray-400">Müşteri e-postası<input required type="email" value={kurvEmail} onChange={(e) => setKurvEmail(e.target.value)} maxLength={200} className="mt-1 w-full rounded border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" /></label>
              </div>
              <div className="md:col-span-2 rounded border border-white/10 bg-black/20 p-3 text-xs text-gray-300">Kurv’un hosted ödeme sayfası açılır. Kart bilgileri uygulamaya gönderilmez. Oluşturulan bağlantıyı buradan açabilir ve işlem durumunu yenileyebilirsiniz.</div>
            </>}

            {needsHostedCard && <GlobalPaymentsHostedForm key={hostedFormAttempt} onToken={submitHostedToken} />}
            {needsCloverHosted && <CloverHostedForm key={providerForCard} providerKey={providerForCard} onToken={submitCloverHostedToken} />}
            {needsAuthorizeHosted && <AuthorizeAcceptForm key={providerForCard} providerKey={providerForCard} onToken={submitAuthorizeToken} />}

            <label className="text-xs text-gray-400">
              Amount
              <input
                className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="100.00"
              />
            </label>

            <label className="text-xs text-gray-400">
              Currency
              <select
                className="w-full px-3 py-2 mt-1 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent disabled:opacity-60"
                value={currency}
                disabled={!!providerInfo?.defaultCurrency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                <option>USD</option>
                <option>CAD</option>
                <option>EUR</option>
              </select>
            </label>

            <input
              className="px-3 py-2 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
              placeholder="Order ID"
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
            />
            <input
              className="px-3 py-2 text-sm text-white border rounded-md outline-none border-white/10 bg-black/30 focus:border-accent"
              placeholder="Invoice number"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-between p-3 mt-4 text-xs text-gray-400 border rounded-lg border-white/10 bg-black/20">
            <span>
              {providerInfo?.name || 'Provider'} ·{' '}
              {providerInfo?.capabilities?.terminalPayment
                ? 'Terminal payment'
                : providerInfo?.capabilities?.tokenizedPayment
                ? 'Tokenized'
                : needsPaypalCheckout
                ? 'PayPal hosted checkout'
                : needsCloverHosted
                ? 'Clover Hosted iFrame tokenization'
                : needsAuthorizeHosted
                ? 'Authorize.Net hosted tokenization'
                : 'Capability unknown'}
            </span>
            {!needsHostedCard && !needsAuthorizeHosted && !needsCloverHosted && <button
              disabled={busy}
              onClick={submit}
              className="px-6 py-2 font-bold text-white rounded-lg bg-accent disabled:opacity-50"
            >
              {busy ? 'İşleniyor…' : needsKurvCheckout ? 'Kurv ödeme bağlantısı oluştur' : needsPaypalCheckout ? 'PayPal ile devam et' : operation === 'sale' ? 'Ödemeyi Al' : 'Provizyon Al'}
            </button>}
            {needsHostedCard && <span className="text-xs text-gray-400">{busy ? 'Ödeme işleniyor…' : 'Ödemeyi Global Payments formundaki düğmeyle gönderin.'}</span>}
            {needsAuthorizeHosted && <span className="text-xs text-gray-400">{busy ? 'Ödeme işleniyor…' : 'Token geldikten sonra işlem otomatik gönderilir.'}</span>}
          </div>

          {kurvRequest && <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-100">
            <div className="font-semibold">Kurv hosted ödeme isteği hazır</div>
            <div className="mt-1 text-xs text-sky-100/70">İşlem: {kurvRequest.transactionId} · Durum: {kurvRequest.status || 'pending'}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={kurvRequest.checkoutUrl} target="_blank" rel="noreferrer" className="rounded bg-sky-300 px-3 py-2 text-xs font-semibold text-slate-900">Kurv ödeme sayfasını aç</a>
              <button type="button" disabled={busy} onClick={async () => {
                setBusy(true); setError('');
                try {
                  const status = await posApi.kurvPaymentStatus(kurvRequest.transactionId, kurvRequest.providerKey);
                  setKurvRequest((current: any) => ({ ...current, ...status }));
                  setResult((current: any) => ({ ...current, status: status.status, pending: ['pending', 'processing', 'created'].includes(String(status.status).toLowerCase()), success: ['paid', 'succeeded', 'success', 'approved', 'completed'].includes(String(status.status).toLowerCase()) }));
                  await load();
                } catch (e: any) { setError(actionError(e)); }
                finally { setBusy(false); }
              }} className="rounded border border-sky-300/40 px-3 py-2 text-xs font-semibold text-sky-100">Durumu yenile</button>
            </div>
          </div>}

          {/* ⭐ Result — case-insensitive */}
          {result && (() => {
            const pending = result.pending || isPending(result.status);
            const success = !!result.success;
            return (
              <div
                className={`mt-4 rounded-lg border p-3 text-sm ${
                  pending
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : success
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-red-500/30 bg-red-500/10 text-red-200'
                }`}
                role="status"
                aria-live="polite"
              >
                <div className="font-semibold">
                  {pending
                    ? result.actionRequired ? 'Provider kimlik doğrulaması bekleniyor' : 'Ödeme terminale gönderildi; kart işlemi bekleniyor'
                    : success
                    ? 'İşlem provider tarafından onaylandı'
                    : 'İşlem tamamlanamadı'}
                </div>
                <div className="mt-1 text-xs opacity-90">
                  {(result.provider || providerForCard || '').toUpperCase()} ·{' '}
                  {operationLabel(result.operation || operation)}
                  {result.status ? ` · ${transactionStatus(result.status, result.operation || operation)}` : ''}
                </div>
                {result.message && <div className="mt-2 text-xs">{result.message}</div>}
                {!success && result.reason && (
                  <div className="mt-1 text-xs">Neden: {result.reason}</div>
                )}
                {result.providerCode && (
                  <div className="mt-1 text-xs opacity-75">
                    Provider kodu: {result.providerCode}
                  </div>
                )}
                {result.internalTransactionId && (
                  <div className="mt-2 text-xs opacity-75">
                    İşlem kayıt no: {result.internalTransactionId}
                  </div>
                )}
                {result.requestId && (
                  <div className="mt-1 text-xs opacity-75">
                    İstek kaydı: {result.requestId}
                  </div>
                )}
                {result.persistenceWarning && (
                  <div className="mt-2 font-medium">{result.persistenceWarning}</div>
                )}
                {result.actionRequired && result.redirectUrl && (
                  <a href={result.redirectUrl} className="mt-3 inline-flex rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white" rel="noreferrer">
                    Provider doğrulamasına devam et
                  </a>
                )}
              </div>
            );
          })()}
        </section>

        {/* --- SON İŞLEMLER --- */}
        <section className="rounded-2xl border border-white/10 bg-[#11151d] p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold">Son İşlemler</h2>
            <button onClick={load} className="text-xs text-accent">
              Yenile
            </button>
          </div>

          <div className="space-y-2">
            {transactions.slice(0, 12).map((t) => {
              const s = String(t.status || '').toLowerCase();
              const op = String(t.operation || '').toLowerCase();
              const transactionProvider = providers.find(
                (item) => String(item.key).toLowerCase() === String(t.provider).toLowerCase()
              );
              const capabilities = transactionProvider?.capabilities || {};
              const statusColor = isApproved(t.status)
                ? 'text-emerald-300'
                : s === 'pending'
                ? 'text-amber-300'
                : 'text-gray-400';

              return (
                <div key={t.id} className="p-3 border rounded-lg border-white/10 bg-black/20">
                  <div className="flex justify-between gap-3 text-sm">
                    <span>
                      {String(t.provider || '').toUpperCase()} · {operationLabel(t.operation)}
                    </span>
                    <span className={statusColor}>
                      {transactionStatus(t.status, t.operation)}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-gray-500">
                    {t.amount} {t.currency} ·{' '}
                    {t.last4
                      ? `•••• ${t.last4}`
                      : String(t.provider).toLowerCase() === 'mypos'
                      ? 'myPOS terminal'
                      : 'tokenized'}
                  </div>
                  {t.error_message && (
                    <div className="mt-1 text-xs text-red-300">{t.error_message}</div>
                  )}

                  {/* Refresh only when the provider supports status queries. */}
                  {capabilities.paymentStatusQuery === true && isPending(t.status) && (
                    <button
                      disabled={actionBusy !== null}
                      onClick={() => refreshTransaction(t.id)}
                      className="px-2 py-1 mt-2 text-xs rounded bg-amber-600/20 text-amber-200 disabled:opacity-50"
                    >
                      {actionBusy === t.id ? 'Sorgulanıyor…' : 'Terminal durumunu yenile'}
                    </button>
                  )}

                  {/* Capture / Void / Refund */}
                  {isApproved(t.status) && ['preauth', 'sale'].includes(op) && (
                    <div className="flex gap-2 mt-2">
                      {op === 'preauth' && capabilities.capture === true && (
                        <button
                          disabled={actionBusy === t.id || actionBusy !== null}
                          onClick={() => action(t.id, 'capture', Number(t.amount))}
                          className="px-2 py-1 text-xs rounded bg-emerald-600/20 text-emerald-300 disabled:opacity-50"
                        >
                          {actionBusy === t.id ? 'İşleniyor…' : 'Capture'}
                        </button>
                      )}
                      {op === 'preauth' && capabilities.void === true && (
                          <button
                            disabled={actionBusy === t.id || actionBusy !== null}
                            onClick={() => action(t.id, 'void')}
                            className="px-2 py-1 text-xs text-red-300 rounded bg-red-600/20 disabled:opacity-50"
                          >
                            Void
                          </button>
                        )}
                      {op === 'sale' && capabilities.refund === true && (
                          <button
                            onClick={() => action(t.id, 'refund', Number(t.amount))}
                            className="px-2 py-1 text-xs text-yellow-200 rounded bg-yellow-600/20"
                          >
                            Refund
                          </button>
                        )}
                    </div>
                  )}
                </div>
              );
            })}
            {!transactions.length && (
              <div className="py-10 text-center text-gray-500">İşlem yok.</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
