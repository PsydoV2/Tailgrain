// Applies an explicit theme before first paint (external file because of the CSP).
try {
  const stored = localStorage.getItem('tailgrain-theme');
  if (stored === 'light' || stored === 'dark') document.documentElement.setAttribute('data-theme', stored);
} catch {
  // storage may be unavailable; the media query still applies
}
