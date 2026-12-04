import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchIntervalInBackground: false,
      staleTime: 0,
      gcTime: 15 * 60 * 1000,
    },
  },
});

export const queryKeys = {
  monthly: ["reports", "monthly"] as const,
  partners: ["reports", "partners"] as const,
  invoices: {
    all: ["invoices"] as const,
    page: (limit: number, offset: number) => ["invoices", "page", { limit, offset }] as const,
  },
  imports: {
    all: ["imports"] as const,
    status: (importId: string) => ["imports", "status", importId] as const,
  },
} as const;
