import tailwindcss from "@tailwindcss/vite";

// The dashboard CSP only permits images and fonts served by Routa.
export default {
  plugins: [tailwindcss()],
  build: { assetsInlineLimit: 0 },
};
