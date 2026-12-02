import { createClient } from '@supabase/supabase-js'
import { reportingFetch } from './errorLog'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  console.error('Missing Supabase environment variables. Check your .env file.')
}

// reportingFetch behaves exactly like fetch; it also records requests the server refuses, so they
// show up in Admin → Health instead of failing silently on someone's phone.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, { global: { fetch: reportingFetch } })
