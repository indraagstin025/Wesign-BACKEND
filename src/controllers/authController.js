import asyncHandler from "../utils/asyncHandler.js";

export const createAuthController = (authService) => {
  return {
    register: asyncHandler(async (req, res) => {
      const { email, password, name, phoneNumber, address } = req.body;
      const additionalData = { name, phoneNumber, address };

      const newUser = await authService.registerUser(email, password, additionalData);

      res.status(201).json({
        success: true,
        message: "Registrasi berhasil. Silakan login.",
        data: {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
        },
      });
    }),

    login: asyncHandler(async (req, res) => {
      const { email, password } = req.body;

      const { session, user } = await authService.loginUser(email, password);

      res.status(200).json({
        success: true,
        message: "Login berhasil",
        data: { 
          user, 
          token: session.access_token, // Kirim token ke client untuk disimpan di localStorage
          refresh_token: session.refresh_token 
        },
      });
    }),

    logout: asyncHandler(async (req, res) => {
      await authService.logoutUser();

      res.status(200).json({
        success: true,
        message: "Anda telah berhasil Logout.",
      });
    }),

    forgotPassword: asyncHandler(async (req, res) => {
      res.status(501).json({ success: false, message: "Fitur lupa password sedang dinonaktifkan sementara metode autentikasi baru digunakan." });
    }),

    resetPassword: asyncHandler(async (req, res) => {
      res.status(501).json({ success: false, message: "Fitur reset password sedang dinonaktifkan." });
    }),

    googleCallback: asyncHandler(async (req, res) => {
      res.status(501).json({ success: false, message: "Login dengan Google OAuth tidak didukung lagi." });
    }),

    // [New Endpoint] Get current user dari Token
    me: asyncHandler(async (req, res) => {
      // route ini biasanya diprotect middleware authMiddleware, sehingga req.user sudah terisi.
      res.status(200).json({
        success: true,
        data: { user: req.user },
      });
    }),

  };
};
