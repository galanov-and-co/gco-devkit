module.exports = {
  ci: {
    collect: {
      staticDistDir: './dist',
      url: ['http://localhost/'],
      numberOfRuns: 3,
      settings: {
        formFactor: 'mobile',
        budgets: require('./performance-budgets.json'),
      },
    },

    assert: {
      preset: 'lighthouse:recommended',
      assertions: {
        // Category gates (tight on mobile)
        'categories:performance': ['error', { minScore: 0.95 }],
        'categories:best-practices': ['error', { minScore: 0.95 }],
        'categories:seo': ['error', { minScore: 0.95 }],
        'categories:accessibility': ['warn', { minScore: 0.95 }],

        // Guard the scoring metrics hard
        'largest-contentful-paint': ['error', { maxNumericValue: 2500 }],
        'total-blocking-time': ['error', { maxNumericValue: 150 }],
        'cumulative-layout-shift': ['error', { maxNumericValue: 0.1 }],

        // Resource efficiency (lean frontend focus)
        'uses-text-compression': 'warn',
        'uses-long-cache-ttl': 'warn',
        'unused-css-rules': 'warn',
        'unused-javascript': ['error', { maxLength: 5000 }],

        // Image optimization - critical for performance
        'modern-image-formats': ['warn', {}],
        'uses-optimized-images': ['warn', {}],
        'efficient-animated-content': ['warn', {}],
        'uses-responsive-images': ['warn', {}],

        // Bundle optimization for lean builds
        'legacy-javascript': ['warn', {}], // Ensure modern JS for modern browsers
        'duplicated-javascript': ['warn', {}], // Catch bundle duplication
        'unminified-css': ['error', {}],
        'unminified-javascript': ['error', {}],

        // Critical resource optimization
        'font-display': ['error', {}], // Ensure font-display: swap
        'uses-rel-preconnect': ['warn', {}],

        // Third-party resource control
        'third-party-summary': ['warn', {}],
        'third-party-facades': ['warn', {}],

        // De-noise: retire or demote less-useful lab metrics
        interactive: 'off', // TTI is retired from scoring
        'max-potential-fid': 'off', // mpFID deprecated; use TBT in lab
        'render-blocking-resources': 'off', // old audit replaced with render-blocking-insight
        'render-blocking-insight': ['warn', { maxLength: 1 }],
        'network-dependency-tree-insight': 'warn', // tradeoff of using Tailwind/DaisyUI
        'first-contentful-paint': ['warn', { maxNumericValue: 2000 }],
        'speed-index': ['warn', { maxNumericValue: 3000 }],

        // PWA stays off unless you actually ship SW+manifest
        'categories:pwa': 'off',
      },
    },
    upload: { target: 'temporary-public-storage' },
  },
};
