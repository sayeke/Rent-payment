/**
 * Stable per-person initial badge tones spaced >= 60 degrees apart on the color wheel.
 * Identity only (pale tint + deep ink text), kept outside status and chart palettes.
 */
const AVATAR_TONES = [
  { bg: '#E6F4F1', text: '#165346' }, // teal-jade
  { bg: '#EEF2FF', text: '#2D3A8C' }, // slate-blue
  { bg: '#FDF2E9', text: '#8A4414' }, // warm amber-ochre
  { bg: '#F5ECF4', text: '#6D2E66' }, // muted plum
  { bg: '#ECF3FA', text: '#1E4E79' }, // steel-sky
  { bg: '#F1F4E8', text: '#3F5A1F' }, // sage-olive
] as const;

export function getTenantAvatarTone(name: string, indexHint?: number): {
  bg: string;
  text: string;
} {
  if (typeof indexHint === 'number' && indexHint >= 0) {
    return AVATAR_TONES[indexHint % AVATAR_TONES.length];
  }
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function getTenantInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}
