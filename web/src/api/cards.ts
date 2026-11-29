import { api } from './client';
import type { Card, ChargeOperation } from './types';

const hostedOnly = () => {
  throw new Error('Ham kart verisiyle işlem kapalı. Hosted/tokenized POS akışını kullanın.');
};

export const cardsApi = {
  filterOptions: async () => {
    const { data } = await api.get('/live-cards/filter-options');
    return data as {
      countries: string[];
      banks: string[];
      statuses: string[];
      cardTypes: string[];
    };
  },

  list: async (params: Record<string, string> = {}) => {
    const { data } = await api.get('/live-cards', { params });
    return data;
  },

  get: async (id: number): Promise<Card> => {
    const { data } = await api.get(`/live-cards/${id}`);
    return data;
  },

  verify: async (_card: string): Promise<any> => hostedOnly(),
  // web/src/api/cards.ts — cardsApi objesine ekle

delete: async (id: number): Promise<{ success: boolean; deletedId: number }> => {
  try {
    const { data } = await api.delete(`/live-cards/${id}`);
    return data;
  } catch (e: any) {
    throw e;
  }
},

  balanceCheck: async (
    _card: string,
    _amount: number,
    opts?: {
      provider?: string;
      refundAmount?: number;
      operation?: ChargeOperation;
    }
  ): Promise<any> => {
    void opts;
    return hostedOnly();
  },

  balanceCheckById: async (
    _id: number,
    _amount: number,
    opts?: {
      provider?: string;
      refundAmount?: number;
      operation?: ChargeOperation;
    }
  ): Promise<any> => {
    void opts;
    return hostedOnly();
  },

recheck: async (
  _id: number,
  _opts: { bulkMode?: boolean; force?: boolean,  fallbackToAuth?: boolean } = {}
): Promise<any> => {
  return hostedOnly();
}
};
