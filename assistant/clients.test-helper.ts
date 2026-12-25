/**
 * A stand-in for `~encore/clients` in the assistant's tests: one vi.fn per
 * endpoint the tools call, so a test can script a service's answer and check
 * the arguments it got. Used as `vi.mock("~encore/clients", ...)`.
 */

import { vi } from "vitest";

export const clients = {
  finance: {
    listAccounts: vi.fn(),
    getOverview: vi.fn(),
    getPortfolio: vi.fn(),
    getPortfolioPosition: vi.fn(),
    listPortfolioTransactions: vi.fn(),
    getQuotes: vi.fn(),
    getPositionNews: vi.fn(),
    listTransactions: vi.fn(),
    transactionTotals: vi.fn(),
    query: vi.fn(),
    listUpcomingDebits: vi.fn(),
    batchTag: vi.fn(),
    listTags: vi.fn(),
    previewGroupedReport: vi.fn(),
    createGroupedReport: vi.fn(),
    getTransaction: vi.fn(),
    listBusinesses: vi.fn(),
    getBusiness: vi.fn(),
    getBusinessEuer: vi.fn(),
    listBusinessDocuments: vi.fn(),
    getExemptionSummary: vi.fn(),
    getExemptionProposal: vi.fn(),
    getCapitalIncomeForecast: vi.fn(),
  },
  documents: {
    listDocumentCategories: vi.fn(),
    listCorrespondents: vi.fn(),
    listDocumentTagFacet: vi.fn(),
    batchUpdateTags: vi.fn(),
    listTaxDocuments: vi.fn(),
    getTaxFormValues: vi.fn(),
    searchDocumentsEndpoint: vi.fn(),
    listDocuments: vi.fn(),
    getDocument: vi.fn(),
    setDocumentFollowUp: vi.fn(),
    findDocumentTextBoxes: vi.fn(),
    createCollection: vi.fn(),
    updateCollectionItem: vi.fn(),
    startCollectionExport: vi.fn(),
    getCollection: vi.fn(),
    getDocumentText: vi.fn(),
    getDocumentReceiptSuggestion: vi.fn(),
    storeGeneratedDocument: vi.fn(),
    createTextDocument: vi.fn(),
    listTextDocuments: vi.fn(),
    appendToTextDocument: vi.fn(),
    updateTextDocument: vi.fn(),
    deleteDocument: vi.fn(),
  },
  photo: {
    listPhotos: vi.fn(),
    getPhotoDetailsBatch: vi.fn(),
    getPhotoFaces: vi.fn(),
    getPhotoPoiMatches: vi.fn(),
    getPhotoOcr: vi.fn(),
    getPhotoCritique: vi.fn(),
    searchPhotosNatural: vi.fn(),
    listRecaps: vi.fn(),
    listAlbums: vi.fn(),
    getPhotosAlbums: vi.fn(),
    getAlbumShares: vi.fn(),
    listPersons: vi.fn(),
    createAlbum: vi.fn(),
    batchUpdateAlbumPhotos: vi.fn(),
    updatePhotoCuration: vi.fn(),
    createPhotoCollage: vi.fn(),
    createPhotoBookApi: vi.fn(),
    listComments: vi.fn(),
  },
  feed: {
    listFeed: vi.fn(),
  },
  collections: {
    createAnyCollection: vi.fn(),
  },
  home: {
    listHomeSystems: vi.fn(),
    getHomeSystem: vi.fn(),
    listHomeParts: vi.fn(),
    getHomePart: vi.fn(),
    createHomeNote: vi.fn(),
    adjustHomePartStock: vi.fn(),
  },
  meter: {
    getMeter: vi.fn(),
    addReading: vi.fn(),
    listMeters: vi.fn(),
    listReadings: vi.fn(),
    getMeterReport: vi.fn(),
    getEnergyReport: vi.fn(),
    listTariffs: vi.fn(),
  },
  aiqueue: {
    acquireSlot: vi.fn(async () => ({ slotId: 1, status: "active", position: 0 })),
    pollSlot: vi.fn(async () => ({ status: "active", position: 0 })),
    releaseSlot: vi.fn(async () => {}),
    cancelSlot: vi.fn(async () => {}),
  },
  realtime: { publishEvent: vi.fn(async () => {}) },
  user: { getLlmStatus: vi.fn(), lendLlmGpu: vi.fn(), returnLlmGpu: vi.fn(), getLlmGpuLease: vi.fn() },
  assistant: { launchSyntheticRun: vi.fn() },
  push: {
    notifyAssistantAnswer: vi.fn(async () => ({ sent: 0, pruned: 0 })),
  },
};

/** Forget scripted answers and recorded calls of the service endpoints. */
export function resetClients(): void {
  for (const service of [clients.finance, clients.documents, clients.photo, clients.meter, clients.home, clients.feed, clients.collections]) {
    for (const fn of Object.values(service)) fn.mockReset();
  }
  clients.push.notifyAssistantAnswer.mockReset();
  clients.push.notifyAssistantAnswer.mockResolvedValue({ sent: 0, pruned: 0 });
}

/** Every service endpoint call, as `service.endpoint`, in order. */
export function calledEndpoints(): string[] {
  const calls: Array<{ name: string; order: number }> = [];
  for (const [service, endpoints] of Object.entries({
    finance: clients.finance, documents: clients.documents, photo: clients.photo, meter: clients.meter, home: clients.home, feed: clients.feed, collections: clients.collections,
  })) {
    for (const [name, fn] of Object.entries(endpoints)) {
      fn.mock.invocationCallOrder.forEach((order) => calls.push({ name: `${service}.${name}`, order }));
    }
  }
  return calls.sort((a, b) => a.order - b.order).map((c) => c.name);
}
