// USAM group logo: the official PNG, copied from the owner's brand files and never redrawn or traced.
// The plate behind it is styled in app/globals.css (.usam-logo). Width and height are set so the page does not jump.
const ASSETS = {
  nav: {src: '/brand/usam-navigation-logo.png', w: 1000, h: 559},
  full: {src: '/brand/usam-logo.png', w: 900, h: 491},
} as const;

export default function UsamLogo({variant = 'nav', size = 30}: {variant?: keyof typeof ASSETS; size?: number}) {
  const a = ASSETS[variant];
  // eslint-disable-next-line @next/next/no-img-element
  return <span className="usam-logo"><img src={a.src} width={Math.round((size * a.w) / a.h)} height={size} alt="USAM" decoding="async"/></span>;
}
