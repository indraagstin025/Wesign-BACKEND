import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";

export default defineConfig([
  // 1. MENGABAIKAN FOLDER BAWAAN/EKSTERNAL/ARTIFACTS
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/generated/**",
      "package-lock.json",
      "laporan_eslint.html",
      "snyk_out.txt",
      "eslint_output.txt"
    ]
  },

  // 2. KONFIGURASI UNTUK KODE EXPRESS.JS ANDA
  {
    files: ["**/*.{js,mjs,cjs}"],
    plugins: { js },
    extends: ["js/recommended"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.es2021
      }
    },
    rules: {
      "no-unused-vars": [
        "warn",
        {
          "argsIgnorePattern": "^_",
          "varsIgnorePattern": "^_",
          "caughtErrorsIgnorePattern": "^_"
        }
      ],
      "no-console": "off",
      "no-useless-assignment": "off",
      "preserve-caught-error": "warn"
    }
  },

  // 3. KONFIGURASI UNTUK TEST FILES & SCRIPTS
  {
    files: [
      "__test__/**/*.{js,mjs,cjs}",
      "**/*.test.js",
      "**/*.spec.js",
      "scripts/**/*.{js,mjs,cjs}"
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
        ...globals.es2021
      }
    },
    rules: {
      "preserve-caught-error": "off",
      "no-unused-vars": "off"
    }
  }
]);
