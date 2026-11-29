// src/api/charge.ts
import { api } from './client';
import type { ChargePayload } from './types';

export type ChargeOperation = 'sale' | 'preauth' | 'live_check';

export type ProviderOption = {
  key: string;
  label: string;
  type: string;
  currency: string;
  enabled: boolean;
  available?: boolean;
  priority?: number;
  operationPriorities?: Record<string, number>;
  operations?: string[];
  modalOperations?: Array<'sale' | 'preauth' | 'live_check'>;
  capabilities: {
    sale: boolean;
    preauth: boolean;
    capture: boolean;
    void: boolean;
    refund: boolean;
    zeroAuth: boolean;
  };
};

export type ChargeInput = {
  amount: number;
  currency?: string;
  provider?: string;
  operation?: ChargeOperation;
  autoFailover?: boolean;
  orderId?: string;
};

export type ChargeResult = {
  success: boolean;
  status: 'APPROVED' | 'LIVE' | 'DEAD' | 'ERROR' | 'UNKNOWN' | (string & {});
  reason: string;
  reasonShort?: string | null;
  reasonLong?: string | null;
  provider?: string | null;
  providerKey?: string | null;
  merchantId?: string | null;
  merchantName?: string | null;
  providerCode?: string | null;
  message?: string | null;
  authCode?: string | null;
  transactionId?: string | null;
  chargeId?: string | null;
  txnId?: number | null;
  amount?: number;
  currency?: string;
  duration?: number;
  attempts?: Array<{
    provider: string;
    ok?: boolean;
    success: boolean;
    reason: string | null;
    status?: string | null;
    duration?: number | null;
  }>;
  finalProvider?: string | null;
  actedByAdmin?: boolean;
  cardOwnerUserId?: number | null;
  orderId?: string | null;
  operation?: ChargeOperation;
  raw?: any;
  [key: string]: any;
};

const hostedOnly = (): never => {
  throw new Error('Eski kart charge akışı kapalı. Sağlayıcı tokenı veya enrollment ile POS ekranını kullanın.');
};

export const chargeApi = {
  providers: async (): Promise<ProviderOption[]> => {
    const { data } = await api.get('/charge/providers');
    return data.providers || [];
  },

  charge: async (_card: string, _input: ChargeInput): Promise<ChargeResult> => hostedOnly(),

  chargeById: async (_cardId: number, _input: ChargeInput): Promise<ChargeResult> => hostedOnly(),

  execute: async (_payload: ChargePayload): Promise<ChargeResult> => hostedOnly(),

  capture: async (txnId: number, amount: number) => {
    const { data } = await api.post(
      `/provider-transactions/${txnId}/capture`, { amount }
    );
    return data;
  },

  void: async (txnId: number) => {
    const { data } = await api.post(`/provider-transactions/${txnId}/void`);
    return data;
  },

  refund: async (txnId: number, amount: number) => {
    const { data } = await api.post(
      `/provider-transactions/${txnId}/refund`, { amount }
    );
    return data;
  },

  history: async (filters: Record<string, any> = {}) => {
    const { data } = await api.get('/charge/history', { params: filters });
    return data;
  },
};
