export const GROUP_LOGO_SIZE = 256;

export function readGroupLogo(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 180_000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : null;
}
