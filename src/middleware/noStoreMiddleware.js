/**
 * Response autentikasi tidak boleh disimpan browser, proxy, atau cache CDN.
 * Token sesi dikirim lewat Set-Cookie dan body berisi CSRF token.
 */
export const noStore = (req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  next();
};

export default noStore;
