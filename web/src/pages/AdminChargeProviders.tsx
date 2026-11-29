import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { adminApi } from '../api/admin';
import { invalidateProviderCache } from '../hooks/useProviderOptions';

type ProviderType = 'clover' | 'authorize' | 'stripe' | 'moneris' | 'mypos' | 'globalpayments-genius' | 'paypal' | 'paypal-nvp' | 'kurv';
type ProviderRow = {
  key: string;
  label: string;
  name: string;
  type: string;
  currency: string;
  environment: string | null;
  certificateFile?: string | null;
  enabled: boolean;
  available: boolean;
  managed: boolean;
  hasCredentials: boolean;
  configError?: boolean;
  capabilities: Record<string, boolean>;
  priority: number;
  operations: string[];
  operationPriorities: Record<string, number>;
  supportedOperations: string[];
};
type Draft = {
  key: string;
  name: string;
  type: ProviderType;
  currency: string;
  environment: string;
  merchantId: string;
  publicKey: string;
  privateKey: string;
  apiLoginId: string;
  transactionKey: string;
  clientKey: string;
  endpoint: string;
  tokenUrl: string;
  chargeUrl: string;
  clientId: string;
  clientSecret: string;
  apiUsername: string;
  apiPassword: string;
  certificateFile: string;
  certificatePassphrase: string;
  apiKey: string;
  appId: string;
  appKey: string;
  accountName: string;
  tokenizationAccountName: string;
  country: string;
  integrationClientId: string;
  integrationClientSecret: string;
  merchantClientId: string;
  merchantClientSecret: string;
  partnerId: string;
  applicationId: string;
  terminalId: string;
  returnUrl: string;
  cancelUrl: string;
  priority: string;
  operations: string[];
};

const emptyDraft = (): Draft => ({
  key: '', name: '', type: 'clover', currency: 'USD', environment: 'sandbox',
  merchantId: '', publicKey: '', privateKey: '', apiLoginId: '', transactionKey: '',
  clientKey: '', endpoint: '', tokenUrl: '', chargeUrl: '', clientId: '',
  clientSecret: '', returnUrl: '', cancelUrl: '', appId: '', appKey: '', accountName: '', tokenizationAccountName: '', country: '',
  integrationClientId: '', integrationClientSecret: '', merchantClientId: '', merchantClientSecret: '', partnerId: '', applicationId: '', terminalId: '',
  apiUsername: '', apiPassword: '', certificateFile: 'PAYPAL_DIAMOND_cert_key_pem.txt', certificatePassphrase: '', apiKey: '', priority: '100', operations: ['sale'],
});

const BILLABLE_OPERATIONS = [
  { key: 'bin_check', label: 'BIN metadata sorgusu' },
  { key: 'hosted_checkout', label: 'Hosted checkout oturumu' },
  { key: 'enrollment_create', label: 'Token enrollment kaydı' },
  { key: 'pos_sale', label: 'POS sale (tokenized)' },
  { key: 'pos_preauth', label: 'POS preauthorization (tokenized)' },
  { key: 'capture', label: 'Capture' },
  { key: 'refund', label: 'Refund' },
  { key: 'void', label: 'Void' },
  { key: 'card_image_mock', label: 'Örnek görsel üretimi' },
] as const;

const PROVIDER_OPERATIONS: Record<ProviderType, string[]> = {
  clover: ['sale', 'preauth', 'capture', 'refund', 'void'],
  authorize: ['sale', 'preauth', 'capture', 'refund', 'void'],
  stripe: ['sale', 'preauth', 'capture', 'refund', 'void'],
  moneris: ['sale', 'preauth', 'capture', 'refund', 'void'],
  mypos: ['sale'],
  'globalpayments-genius': ['sale', 'preauth', 'capture', 'refund', 'void'],
  paypal: ['sale', 'capture', 'refund'],
  'paypal-nvp': ['sale', 'capture'],
  kurv: ['sale'],
};

export default function AdminChargeProviders() {
  const [rows, setRows] = useState<ProviderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [vaultReady, setVaultReady] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [policies, setPolicies] = useState<Record<string, { priority: number; operations: string[]; operationPriorities: Record<string, number> }>>({});
  const [assignmentAction, setAssignmentAction] = useState('sale');
  const [assignmentType, setAssignmentType] = useState('');
  const [assignmentAccount, setAssignmentAccount] = useState('');
  const [fees, setFees] = useState<Record<string, string | number>>({});
  const [connectionResults, setConnectionResults] = useState<Record<string, { success: boolean; message: string }>>({});

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get('/admin/providers');
      setRows(data.providers || []);
      setVaultReady(data.credentialStorageReady === true);
      const settings = await adminApi.settings();
      setFees(Object.fromEntries(BILLABLE_OPERATIONS.map(({ key }) => [key, settings?.fees?.[key] ?? ''])));
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'Provider listesi yüklenemedi');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  function resetForm() {
    setDraft(emptyDraft());
    setEditingKey(null);
  }

  async function toggle(key: string, enabled: boolean) {
    setSaving(key);
    setSaved(false);
    setError(null);
    const previous = rows;
    setRows((current) => current.map((p) => p.key === key ? { ...p, enabled } : p));
    try {
      await api.put(`/admin/providers/${encodeURIComponent(key)}/status`, { enabled });
      invalidateProviderCache();
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setRows(previous);
      setError(e?.response?.data?.error || e?.message || 'Provider durumu kaydedilemedi');
    } finally {
      setSaving(null);
    }
  }

  async function testConnection(provider: ProviderRow) {
    setSaving(provider.key);
    setConnectionResults((current) => ({ ...current, [provider.key]: { success: false, message: 'Bağlantı sınanıyor…' } }));
    try {
      const { data } = await api.post(`/pos/providers/${encodeURIComponent(provider.key)}/test`);
      setConnectionResults((current) => ({ ...current, [provider.key]: { success: data.success === true, message: data.success ? 'Bağlantı doğrulandı' : 'Kimlik doğrulama başarısız' } }));
    } catch (e: any) {
      setConnectionResults((current) => ({ ...current, [provider.key]: { success: false, message: e?.response?.data?.error || e?.message || 'Bağlantı testi başarısız' } }));
    } finally { setSaving(null); }
  }

  async function savePolicy(provider: ProviderRow) {
    const policy = policies[provider.key] || { priority: provider.priority, operations: provider.operations, operationPriorities: provider.operationPriorities || {} };
    setSaving(provider.key); setError(null);
    try {
      await api.put(`/admin/providers/${encodeURIComponent(provider.key)}/policy`, policy);
      await load(); invalidateProviderCache(); setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e: any) { setError(e?.response?.data?.error || e?.message || 'Processor ayarları kaydedilemedi'); }
    finally { setSaving(null); }
  }

  async function assignAction() {
    const provider = rows.find((row) => row.key === assignmentAccount && row.type === assignmentType);
    if (!provider || !provider.available || !provider.supportedOperations.includes(assignmentAction)) return;
    const current = policies[provider.key] || { priority: provider.priority, operations: provider.operations, operationPriorities: provider.operationPriorities || {} };
    if (current.operations.includes(assignmentAction)) {
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
      return;
    }
    setSaving(provider.key); setError(null);
    try {
      await api.put(`/admin/providers/${encodeURIComponent(provider.key)}/policy`, {
        priority: current.priority,
        operations: [...current.operations, assignmentAction],
        operationPriorities: { ...current.operationPriorities, [assignmentAction]: current.operationPriorities[assignmentAction] || current.priority },
      });
      await load(); invalidateProviderCache(); setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'İşlem provider hesabına atanamadı');
    } finally { setSaving(null); }
  }

  async function saveFees(event: FormEvent) {
    event.preventDefault();
    setSaving('fees'); setError(null); setSaved(false);
    try {
      const normalized = Object.fromEntries(BILLABLE_OPERATIONS.map(({ key }) => [key, Number(fees[key] ?? 0)]));
      await adminApi.saveSettings({ fees: normalized });
      setFees(normalized);
      setSaved(true); window.setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'İşlem ücretleri kaydedilemedi');
    } finally { setSaving(null); }
  }

  function edit(provider: ProviderRow) {
    setEditingKey(provider.key);
    setDraft({ ...emptyDraft(), key: provider.key, name: provider.name, type: provider.type as ProviderType, currency: provider.currency, environment: provider.environment || 'sandbox', certificateFile: provider.certificateFile || 'PAYPAL_DIAMOND_cert_key_pem.txt', priority: String(provider.priority), operations: provider.operations });
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(editingKey || 'new');
    setError(null);
    setSaved(false);
    try {
      const payload = { ...draft, priority: Number(draft.priority) };
      if (editingKey) {
        await api.put(`/admin/providers/${encodeURIComponent(editingKey)}`, payload);
      } else {
        await api.post('/admin/providers', payload);
      }
      resetForm();
      await load();
      invalidateProviderCache();
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'Provider kaydedilemedi');
    } finally {
      setSaving(null);
    }
  }

  async function remove(provider: ProviderRow) {
    if (!window.confirm(`${provider.name} provider kaydı silinsin mi?`)) return;
    setSaving(provider.key);
    setError(null);
    try {
      await api.delete(`/admin/providers/${encodeURIComponent(provider.key)}`);
      await load();
      invalidateProviderCache();
      if (editingKey === provider.key) resetForm();
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'Provider silinemedi');
    } finally {
      setSaving(null);
    }
  }

  const field = (label: string, key: Exclude<keyof Draft, 'priority' | 'operations'>, secret = false, required = true) => (
    <label className="block text-xs text-gray-400">
      {label}
      <input
        type={secret ? 'password' : 'text'}
        autoComplete={secret ? 'new-password' : 'off'}
        required={required && !editingKey}
        value={draft[key]}
        onChange={(e) => setDraft((current) => ({ ...current, [key]: e.target.value }))}
        className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"
        placeholder={editingKey && secret ? 'Boş bırakılırsa mevcut değer korunur' : ''}
      />
    </label>
  );

  const shownRows = rows.filter((p) => `${p.name} ${p.key} ${p.type}`.toLowerCase().includes(query.toLowerCase()) && (statusFilter === 'all' || (statusFilter === 'enabled' ? p.enabled : !p.enabled)));
  const groupedRows = [...new Set(shownRows.map((p) => p.type))].map((type) => ({
    type,
    accounts: shownRows.filter((p) => p.type === type).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name)),
  }));
  const assignmentTypes = [...new Set(rows.filter((p) => p.available && p.supportedOperations.includes(assignmentAction)).map((p) => p.type))];
  const assignmentAccounts = rows.filter((p) => p.type === assignmentType && p.available && p.supportedOperations.includes(assignmentAction));

  useEffect(() => {
    if (!assignmentTypes.includes(assignmentType)) {
      const nextType = assignmentTypes[0] || '';
      setAssignmentType(nextType);
      setAssignmentAccount(rows.find((p) => p.type === nextType && p.available && p.supportedOperations.includes(assignmentAction))?.key || '');
      return;
    }
    if (!assignmentAccounts.some((p) => p.key === assignmentAccount)) setAssignmentAccount(assignmentAccounts[0]?.key || '');
  }, [rows, assignmentAction, assignmentType, assignmentAccount]);

  if (loading && !rows.length) return <div className="p-8 text-gray-400">Yükleniyor…</div>;

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">🎛️ Ödeme Provider Yönetimi</h1>
        {saved && <span className="text-xs text-green-500">✅ Kaydedildi</span>}
      </div>
      <p className="text-xs text-gray-500">
        Provider kayıtları API sunucusunda şifreli saklanır. Aktiflik değişikliği POS provider listesine ve ödeme API’lerine anında uygulanır.
      </p>
      {!vaultReady && (
        <div className="rounded border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm text-yellow-200">
          Yeni provider eklemek için sunucuda PROCESSOR_VAULT_KEY ayarlanmalı. Var olan provider’ların durumunu yönetebilirsiniz.
        </div>
      )}
      {error && <div className="rounded border border-red-500 p-3 text-sm text-red-300" role="alert">{error}</div>}

      <section className="space-y-3">
        <form onSubmit={saveFees} className="space-y-3 rounded border border-border bg-bg-card p-4">
          <div><h2 className="text-sm font-semibold">İşlem başına kredi bedeli</h2><p className="mt-1 text-[11px] text-gray-500">Backend, her işlemden önce üyelik kredisini doğrular ve ücreti sunucu tarafında uygular. Ücretler kredi cinsindendir; 0 değerinde işlem için de pozitif bakiye gerekir.</p></div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{BILLABLE_OPERATIONS.map(({ key, label }) => <label key={key} className="text-xs text-gray-400">{label}<input type="number" min="0" step="0.01" value={fees[key] ?? ''} onChange={(e) => setFees((current) => ({ ...current, [key]: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white" /></label>)}</div>
          <button type="submit" disabled={saving !== null} className="rounded bg-accent px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">İşlem ücretlerini kaydet</button>
        </form>
        <div className="flex flex-wrap gap-2"><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Processor ara…" className="rounded border border-border bg-bg-input px-3 py-2 text-sm" /><select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded border border-border bg-bg-input px-3 py-2 text-sm"><option value="all">Tüm durumlar</option><option value="enabled">Aktif</option><option value="disabled">Pasif</option></select></div>
        <div className="rounded border border-border bg-bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold">İşlemi processor hesabına bağla</h2>
          <div className="grid gap-3 md:grid-cols-4">
            <label className="text-xs text-gray-400">İşlem<select value={assignmentAction} onChange={(e) => setAssignmentAction(e.target.value)} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white">{['sale','preauth','capture','refund','void'].map((op) => <option key={op} value={op}>{op}</option>)}</select></label>
            <label className="text-xs text-gray-400">Processor<select value={assignmentType} onChange={(e) => { setAssignmentType(e.target.value); setAssignmentAccount(rows.find((p) => p.type === e.target.value && p.available && p.supportedOperations.includes(assignmentAction))?.key || ''); }} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="">Processor seçin</option>{assignmentTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
            <label className="text-xs text-gray-400">Alt hesap<select value={assignmentAccount} onChange={(e) => setAssignmentAccount(e.target.value)} disabled={!assignmentAccounts.length} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="">Alt hesap seçin</option>{assignmentAccounts.map((p) => <option key={p.key} value={p.key}>{p.name} · {p.key}{p.enabled ? ' · aktif' : ' · pasif'}</option>)}</select></label>
            <div className="flex items-end"><button type="button" onClick={assignAction} disabled={!assignmentAccount || saving === assignmentAccount} className="w-full rounded bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">İşlemi hesaba ekle</button></div>
          </div>
          <p className="mt-2 text-[11px] text-gray-500">Bu işlem seçilen hesabın izin listesine eklenir. Aynı işlemde kullanılan diğer hesaplar ve öncelikleri korunur.</p>
        </div>
        {groupedRows.map(({ type, accounts }, groupIndex) => <details key={type} open={groupIndex === 0} className="overflow-hidden rounded border border-border bg-bg-card">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{type} <span className="ml-2 text-xs font-normal text-gray-500">{accounts.length} alt hesap · {accounts.filter((p) => p.enabled).length} aktif</span></summary>
          <div className="overflow-x-auto border-t border-border"><table className="w-full min-w-[1050px] text-left text-xs"><thead className="bg-bg-card text-gray-400"><tr>{['Alt hesap', 'Durum', 'Öncelik', 'İşlemler', 'Sağlayıcı özellikleri', 'Yönetim'].map((x) => <th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>
          {accounts.map((p) => {
            const policy = policies[p.key] || { priority: p.priority, operations: p.operations, operationPriorities: p.operationPriorities || {} };
            const ops = ['sale', 'preauth', 'capture', 'refund', 'void'];
            return <tr key={p.key} className="border-t border-border align-top"><td className="p-3"><div className="font-semibold text-white">{p.name}</div><div className="mt-1 font-mono text-gray-500">{p.key} · {p.type} · {p.currency}{p.environment ? ` · ${p.environment}` : ''}</div><div className="mt-1 text-gray-500">{p.hasCredentials ? 'Kimlik bilgileri kayıtlı' : 'Kimlik bilgisi eksik'}{!p.available && ' · sunucuda yüklenmemiş'}</div></td>
              <td className="p-3"><label className="flex items-center gap-2"><input type="checkbox" checked={p.enabled} disabled={saving === p.key || (!p.available && !p.enabled)} onChange={(e) => toggle(p.key, e.target.checked)} className="h-4 w-4 accent-accent" />{p.enabled ? 'Aktif' : 'Pasif'}</label></td>
              <td className="p-3"><input type="number" min={1} max={10000} value={policy.priority} onChange={(e) => setPolicies((old) => ({ ...old, [p.key]: { ...policy, priority: Number(e.target.value) } }))} className="w-20 rounded border border-border bg-bg-input px-2 py-1" /></td>
              <td className="p-3"><div className="space-y-1">{ops.map((op) => <div key={op} className="flex items-center gap-2"><label className="flex min-w-[78px] items-center gap-1"><input type="checkbox" checked={policy.operations.includes(op)} disabled={!p.supportedOperations.includes(op)} onChange={(e) => setPolicies((old) => ({ ...old, [p.key]: { ...policy, operations: e.target.checked ? [...policy.operations, op] : policy.operations.filter((x) => x !== op) } }))} />{op}</label>{policy.operations.includes(op) && <input aria-label={`${op} önceliği`} title="Bu işlemde küçük sayı önce çalışır" type="number" min={1} max={10000} value={policy.operationPriorities[op] ?? policy.priority} onChange={(e) => setPolicies((old) => ({ ...old, [p.key]: { ...policy, operationPriorities: { ...policy.operationPriorities, [op]: Number(e.target.value) } } }))} className="w-16 rounded border border-border bg-bg-input px-1 py-0.5" />}</div>)}</div><span className="mt-1 block text-[10px] text-gray-500">İşlem önceliği: küçük sayı önce</span></td>
              <td className="p-3 text-gray-400">{Object.entries(p.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ') || '—'}</td>
              <td className="p-3"><div className="flex flex-col items-start gap-2"><button type="button" onClick={() => savePolicy(p)} disabled={saving === p.key} className="text-blue-300">Ayarları kaydet</button>{['authorize', 'kurv'].includes(p.type) && <><button type="button" onClick={() => testConnection(p)} disabled={saving === p.key || !p.available || !p.enabled} className="text-emerald-300">Bağlantıyı test et</button>{connectionResults[p.key] && <span className={connectionResults[p.key].success ? 'text-emerald-300' : 'text-amber-300'}>{connectionResults[p.key].message}</span>}</>}{p.managed && <><button type="button" onClick={() => edit(p)} className="text-blue-300">Kimlik bilgileri</button><button type="button" onClick={() => remove(p)} disabled={saving === p.key} className="text-red-300">Sil</button></>}</div></td>
            </tr>;
          })}
          </tbody></table></div>
        </details>)}
        {!shownRows.length && <div className="rounded border border-border p-5 text-center text-gray-500">Eşleşen processor yok.</div>}
      </section>

      <form onSubmit={submit} className="space-y-4 rounded border border-border bg-bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{editingKey ? `Provider düzenle · ${editingKey}` : 'Yeni provider ekle'}</h2>
          {editingKey && <button type="button" onClick={resetForm} className="text-xs text-gray-400">Düzenlemeyi iptal et</button>}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {field('Provider key', 'key', false, true)}
          {field('Ekran adı', 'name')}
          <label className="block text-xs text-gray-400">Provider türü
            <select value={draft.type} disabled={Boolean(editingKey)} onChange={(e) => setDraft((current) => { const type = e.target.value as ProviderType; return { ...emptyDraft(), key: current.key, name: current.name, type, currency: current.currency, operations: PROVIDER_OPERATIONS[type] }; })} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white">
              <option value="clover">Clover</option><option value="authorize">Authorize.Net</option><option value="stripe">Stripe</option><option value="moneris">Moneris</option><option value="mypos">myPOS terminal</option><option value="globalpayments-genius">Global Payments Genius</option><option value="kurv">Kurv</option><option value="paypal">PayPal</option><option value="paypal-nvp">PayPal NVP</option>
            </select>
          </label>
          {field('Para birimi (ISO)', 'currency')}
          <label className="block text-xs text-gray-400">Öncelik (küçük sayı önce)<input type="number" min={1} max={10000} value={draft.priority} onChange={(e) => setDraft((old) => ({ ...old, priority: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white" /></label>
          <fieldset className="md:col-span-2"><legend className="text-xs text-gray-400">İzin verilen işlemler</legend><div className="mt-2 flex flex-wrap gap-3">{PROVIDER_OPERATIONS[draft.type].map((op) => <label key={op} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={draft.operations.includes(op)} onChange={(e) => setDraft((old) => ({ ...old, operations: e.target.checked ? [...old.operations, op] : old.operations.filter((x) => x !== op) }))} />{op}</label>)}</div></fieldset>
          {draft.type === 'clover' && <>
            <label className="block text-xs text-gray-400">Environment<select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
            {field('Clover merchant ID', 'merchantId')}{field('Hosted iFrame public token (apiAccessKey)', 'publicKey', true)}{field('Hosted iFrame private token (yalnızca sunucu)', 'privateKey', true)}
            <p className="md:col-span-2 text-xs text-gray-500">Clover Merchant Dashboard’da “Hosted iFrame + API/SDK” türü için üretilmiş public/private çifti kullanın. Public token forma verilir; private token sadece sunucuda Bearer olarak kullanılır. “API” türündeki eski anahtar çiftini karıştırmayın.</p>
          </>}
          {draft.type === 'authorize' && <>
            <label className="block text-xs text-gray-400">Environment
              <select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select>
            </label>
            {field('API Login ID', 'apiLoginId', true)}{field('Transaction Key', 'transactionKey', true)}
            {field('Accept Client Key', 'clientKey', true)}
          </>}
          {draft.type === 'stripe' && <>{field('Stripe secret key (sandbox için sk_test_)', 'apiKey', true)}<p className="md:col-span-2 text-[11px] text-gray-500">Stripe.js/Elements veya hosted Checkout tarafından üretilen ödeme yöntemi/session kullanılır. Gizli anahtar yalnızca sunucuda saklanır.</p></>}
          {draft.type === 'moneris' && <>
            <label className="block text-xs text-gray-400">Environment<select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
            {field('Merchant ID', 'merchantId')}{field('API key (veya OAuth client credentials)', 'apiKey', true, false)}{field('OAuth client ID', 'clientId', true, false)}{field('OAuth client secret', 'clientSecret', true, false)}
            <p className="md:col-span-2 text-[11px] text-gray-500">Ödeme formu Moneris Hosted Tokenization/Checkout tokenı göndermelidir; kart alanları uygulama sunucusuna gönderilmez.</p>
          </>}
          {draft.type === 'mypos' && <>
            <label className="block text-xs text-gray-400">Environment<select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
            {field('Integration client ID', 'integrationClientId', true)}{field('Integration client secret', 'integrationClientSecret', true)}{field('Partner ID', 'partnerId')}{field('Application ID', 'applicationId')}{field('Merchant client ID', 'merchantClientId', true)}{field('Merchant client secret', 'merchantClientSecret', true)}{field('Terminal ID (8 hane)', 'terminalId')}
          </>}
          {draft.type === 'globalpayments-genius' && <>
            <label className="block text-xs text-gray-400">Environment<select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
            {field('Application ID', 'appId')}{field('Application key', 'appKey', true)}{field('Transaction account name', 'accountName')}{field('Tokenization account name (optional)', 'tokenizationAccountName', false, false)}{field('Country code (2 letters)', 'country')}
            <p className="md:col-span-2 text-[11px] text-gray-500">Hosted Fields formu Global Payments üzerinde tokenize eder; server sale isteğine yalnızca PMT_ tokenı gönderilir.</p>
          </>}
          {draft.type === 'paypal' && <>
            <label className="block text-xs text-gray-400">Environment
              <select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select>
            </label>
            {field('Client ID', 'clientId', true)}{field('Client secret', 'clientSecret', true)}
            {field('Return URL (HTTPS)', 'returnUrl')}{field('Cancel URL (HTTPS)', 'cancelUrl')}
          </>}
          {draft.type === 'paypal-nvp' && <>
            <label className="block text-xs text-gray-400">Environment
              <select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select>
            </label>
            {field('API Username', 'apiUsername', true)}{field('API Password', 'apiPassword', true)}
            {field('Certificate filename veya Render /etc/secrets yolu', 'certificateFile')}{field('Certificate passphrase (if needed)', 'certificatePassphrase', true, false)}
            {field('Return URL (HTTPS)', 'returnUrl')}{field('Cancel URL (HTTPS)', 'cancelUrl')}
            <p className="md:col-span-2 text-[11px] text-gray-500">Render’da PEM dosyasını API servisine Secret File olarak ekleyin ve /etc/secrets/filename.pem yolunu girin. Yerelde dosya api/data içinde kalır. Path traversal ve symlink kabul edilmez.</p>
          </>}
          {draft.type === 'kurv' && <>
            <label className="block text-xs text-gray-400">Environment
              <select value={draft.environment} onChange={(e) => setDraft((current) => ({ ...current, environment: e.target.value }))} className="mt-1 w-full rounded border border-border bg-bg-input px-2 py-2 text-sm text-white"><option value="sandbox">Sandbox</option><option value="production">Production</option></select>
            </label>
            {field('Kurv API key (kp_test_ / kp_live_)', 'apiKey', true)}
            <p className="md:col-span-2 text-[11px] text-gray-500">Kurv hosted payment request kullanır. Kart bilgileri Kurv’un güvenli ödeme sayfasında girilir; API anahtarı şifreli kasada saklanır.</p>
          </>}
        </div>
        {editingKey && <p className="text-[11px] text-gray-500">Credential alanlarını boş bırakmak kayıtlı değeri korur. Provider güncellemesi aktiflik durumunu değiştirmez.</p>}
        <div className="flex gap-2">
          <button type="submit" disabled={saving !== null || (!vaultReady && !editingKey)} className="rounded bg-accent px-4 py-2 text-sm font-semibold text-black disabled:opacity-50">{saving ? 'Kaydediliyor…' : editingKey ? 'Değişiklikleri kaydet' : 'Provider ekle'}</button>
          <button type="button" onClick={load} className="rounded border border-border px-3 py-2 text-xs text-gray-400">Yenile</button>
        </div>
      </form>
    </div>
  );
}
