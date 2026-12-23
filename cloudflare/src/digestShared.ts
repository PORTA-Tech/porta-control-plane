export const PAGE_BG = '#0B0D11';
export const CARD_BG = '#14171C';
export const HAIRLINE = '#2A3038';
export const HEADLINE = '#F2F4F7';
export const BODY = '#DFE3E9';
export const MUTED = '#8B929E';
export const META = '#6F7885';
export const ACCENT = '#3FBF7F';
export const ACCENT_TEXT = '#0E2A1C';
export const AWAY = '#232931';
export const GAP_TRACK = '#171A20';
export const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
export const SERIF = "Georgia,'Times New Roman',serif";
export function escapeHtml(s:string):string{return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
export function fmtMinutes(seconds:number):string{
 const m=Math.round(Math.max(0,seconds)/60);if(m<60)return m+'m';
 const h=Math.floor(m/60),rem=m%60;return rem===0?h+'h':h+'h '+String(rem).padStart(2,'0')+'m';
}
