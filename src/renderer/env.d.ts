import type { AdvisorApi } from '../shared/types';

declare global {
  interface Window {
    advisorApi?: AdvisorApi;
  }
}

export {};
