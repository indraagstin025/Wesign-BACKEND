import { createClient } from '@supabase/supabase-js';
import 'dotenv/config.js';

const supabaseAdmin = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
        }
    }
);

export const supabaseBucket = process.env.SUPABASE_BUCKET_NAME;
export const SITE_URL = process.env.SITE_URL;
export default supabaseAdmin;