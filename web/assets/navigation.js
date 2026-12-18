const path = window.location.pathname.replace(/\/$/, '') || '/';
const routes = new Set(['/', '/report', '/cases', '/architecture', '/user']);

for (const header of document.querySelectorAll('body > header, main > header, .report-page > header')) {
  header.classList.add('tester-topbar');
}

for (const nav of document.querySelectorAll('nav[aria-label]')) {
  nav.classList.add('tester-nav');
  const header = nav.closest('header');

  for (const link of nav.querySelectorAll('a[href]')) {
    const target = new URL(link.href, window.location.origin);
    const targetPath = target.pathname.replace(/\/$/, '') || '/';
    if (!routes.has(targetPath)) continue;

    link.classList.add('tester-nav-link');
    if (targetPath === path) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  if (!header?.querySelector('.tester-nav-brand')) {
    const existingBrand = header?.querySelector('.brand');
    if (existingBrand) {
      existingBrand.classList.add('tester-nav-brand');
      existingBrand.setAttribute('href', '/');
    } else {
      const brand = document.createElement('a');
      brand.className = 'tester-nav-brand';
      brand.href = '/';
      brand.setAttribute('aria-label', 'Tester 质量控制台');
      brand.innerHTML = '<span class="brand-mark" aria-hidden="true">T</span><span>Tester</span>';
      header?.insertBefore(brand, nav);
    }
  }
}
