export const ACCENT_OPTIONS = [
  { value: 'blue', label: '蓝色', base: '#2563eb', hover: '#1d4ed8', active: '#1e40af' },
  { value: 'red', label: '红色', base: '#dc2626', hover: '#b91c1c', active: '#991b1b' },
  { value: 'green', label: '绿色', base: '#15803d', hover: '#166534', active: '#14532d' },
  { value: 'orange', label: '橙色', base: '#c2410c', hover: '#9a3412', active: '#7c2d12' },
  { value: 'purple', label: '紫色', base: '#7c3aed', hover: '#6d28d9', active: '#5b21b6' },
  { value: 'black', label: '黑色', base: '#111111', hover: '#333333', active: '#000000' }
];

export const DEFAULT_ACCENT = 'blue';
export const ACCENT_VALUES = ACCENT_OPTIONS.map((option) => option.value);

export function resolveAccent(value) {
  return ACCENT_OPTIONS.find((option) => option.value === value) || ACCENT_OPTIONS[0];
}
