import { QueryClient } from "@tanstack/react-query";

/** One client for the page and for the wallet code, which loads later. */
export const queryClient = new QueryClient();
