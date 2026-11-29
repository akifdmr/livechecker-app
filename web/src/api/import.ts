export const importApi = {
  smart: async (
    _cards: string[],
    _routeCvvless: boolean,
    _onEvent: (data: any) => void,
    _signal?: AbortSignal,
    _opts?: { fallbackToAuth?: boolean }
  ): Promise<void> => {
    throw new Error('Ham kart listesiyle import kapalı. İşlemi sağlayıcının hosted/tokenization POS akışından başlatın.');
  },
};

