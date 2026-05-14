export default [
  {
    ignores: [
      "coverage/**",
      "node_modules/**",
      "prisma/generated/**",
    ],
  },
  {
    files: ["src/**/*.js", "__test__/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      "no-console": "off",
      "no-undef": "off",
      "no-unused-vars": ["warn", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
      }],
    },
  },
];
