import type { CheckStreamOpts } from './types';

export const checkApi = {
  /**
   * NDJSON streaming toplu kart işlemi
   * @param cards      "PAN|exp|cvv" formatında kart listesi
   * @param onEvent    Her satır için çağrılır
   * @param signal     AbortSignal (opsiyonel)
   * @param opts       { provider?, operation?, amount? } (opsiyonel)
   */
  stream: async (
    _cards: string[],
    _onEvent: (data: any) => void,
    _signal?: AbortSignal,
    _opts?: CheckStreamOpts
  ) => {
    throw new Error('Ham kart listesiyle toplu kontrol kapalı. Hosted/tokenized POS akışını kullanın.');
  },
};
