import {createClient} from '@supabase/supabase-js';

let config = null, supabase = null;

// Runtime settings come from the API so one build works in every environment.
export async function loadConfig() {
  if (config) return config;
  const response = await fetch('/api/config');
  if (!response.ok) throw Error('The store is temporarily unavailable. Please try again shortly.');
  config = await response.json();
  if (config.supabase_url && config.supabase_key) {
    supabase = createClient(config.supabase_url, config.supabase_key, {auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true}});
  }
  return config;
}

export const auth = () => supabase?.auth ?? null;

export async function accessToken() {
  if (!supabase) return null;
  const {data} = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

function message(data) {
  if (typeof data?.detail === 'string') return data.detail;
  if (Array.isArray(data?.detail)) return data.detail.map(e => `${e.loc.slice(1).join(' ')}: ${e.msg}`).join('. ');
  return 'Please check your details and try again.';
}

/** JSON API call. Pass `body` to POST (or set `method`); `raw` sends a Blob/File as-is. */
export async function api(path, {body, method, raw} = {}) {
  // Public catalog/config calls go without a token so the CDN can serve them from cache.
  const isPublic = /^\/(products|config)(\/|\?|$)/.test(path) && !body;
  const token = isPublic ? null : await accessToken();
  const headers = {...(token ? {Authorization: 'Bearer ' + token} : {})};
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  if (raw) headers['Content-Type'] = 'application/octet-stream';
  const response = await fetch('/api' + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { /* non-JSON error page */ }
  if (!response.ok) {
    const error = Error(data ? message(data) : 'Something went wrong. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

export const money = cents => new Intl.NumberFormat('en-CA', {style: 'currency', currency: 'CAD'}).format(cents / 100);
