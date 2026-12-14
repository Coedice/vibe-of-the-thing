export default [
  {
    ignores: [
      "node_modules/**",
      ".venv/**",
      "_site/**",
      ".bundle/**",
      "vendor/**",
      ".jekyll-cache/**",
      "**/*.scss",
      "**/*.css",
      "assets/lib/**"
    ]
  },
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "script",
      globals: {
        window: "readonly",
        document: "readonly",
        history: "readonly",
        location: "readonly",
        navigator: "readonly",
        fetch: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        Blob: "readonly",
        Worker: "readonly",
        DOMParser: "readonly",
        Intl: "readonly",
        d3: "readonly",
        clearTimeout: "readonly",
        requestAnimationFrame: "readonly",
        getComputedStyle: "readonly",
        matchMedia: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        btoa: "readonly",
        atob: "readonly",
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        global: "readonly",
        setImmediate: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly"
      }
    },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "no-console": "off",
      "semi": ["error", "always"],
      "quotes": ["error", "double", { avoidEscape: true }],
      "comma-dangle": ["error", "never"],
      "indent": ["error", 2]
    }
  }
];

