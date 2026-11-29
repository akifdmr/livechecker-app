// src/api/checkout.ts
import { api } from './client';

export const checkoutApi = {
  create: async (amount: number, currency = 'usd'): Promise<{ id: string; url: string }> => {
    const { data } = await api.post('/credits/checkout', { amount, currency });
    return data;
  },

  getStatus: async (sessionId: string): Promise<{
    status: string;
    paymentStatus: string;
    amount: number;
    creditsAdded: number;
  }> => {
    const { data } = await api.get(`/credits/checkout/${sessionId}`);
    return data;
  },
};