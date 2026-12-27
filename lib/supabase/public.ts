import { createClient } from "@supabase/supabase-js";

import { supabasePublicConfiguration } from "./config";

export function createPublicClient() {
  const { publishableKey, url } = supabasePublicConfiguration();

  return createClient(url, publishableKey, {
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}
