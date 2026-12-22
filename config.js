// Team connection settings. Teammates only need to sign in.
// The publishable key is safe to publish: access is protected by sign-in and Row Level Security.
window.HIVE_CONFIG = {
  supabaseUrl: 'https://tdspigpkonterjwxiwum.supabase.co',
  supabaseAnonKey: 'sb_publishable_JnVn0GsETQmDLEXnk8SNxA_J-7ZXtAo',
  // Image storage (Cloudflare Worker + R2, see cloudflare/worker.js)
  filesUrl: 'https://hive-files.aluruarunkumar19.workers.dev',
  // Company shown under the app name, and its colours (light and dark mode)
  company: 'ARSA flex',
  accent: '#14845a',
  accentDark: '#3ddc97',
};
