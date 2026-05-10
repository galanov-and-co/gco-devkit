---
description: "Frontend asset handling rules for images, fonts, and static files"
---
# Assets Rules

**Last Updated:** 2026-02-01

---

## 1. Logo Requirements

Use SVG as the primary logo format for scalability and minimal file size.

Provide PNG fallback at `public/logo.png` (512×512px minimum) for contexts requiring raster formats.

Store SVG and PNG logos in `frontend/public/`.

Logo design requirements:

- Transparent background
- Recognizable at 16×16 favicon resolution
- Works in both light and dark modes
- Includes meaningful alt text for accessibility

---

## 2. Favicon Generation

Generate all favicons using [RealFaviconGenerator](https://realfavicongenerator.net/), extract in `frontend/public/`,
and update icon's links and meta in [BaseLayout.astro](../../../frontend/src/layouts/BaseLayout.astro) if necessary.

---

## 3. Favicon Validation & Verification

Verify asset file paths in manifests for correctness.

Validation requirements:

- Use [RealFaviconGenerator Favicon Checker](https://realfavicongenerator.net/favicon_checker)
- Check the browser console for missing asset errors
- Validate PWA manifest using [Manifest Validator](https://manifest-validator.appspot.com/)

---

## 4. Asset Optimization

Compress PNG files without compromising visual quality.

Use multi-size ICO files for better quality across resolutions.
