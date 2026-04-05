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
      const fingerprint = {
        ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
        userAgent: req.headers['user-agent']
      };

      const { session, user } = await authService.loginUser(email, password, fingerprint);

      res.status(200).json({
        success: true,
        message: "Login berhasil",
        data: { 
          user, 
          token: session.access_token,
          refresh_token: session.refresh_token,
          expires_in: session.expires_in
        },
      });
    }),

    refreshToken: asyncHandler(async (req, res) => {
      const { refresh_token } = req.body;
      const fingerprint = {
        ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
        userAgent: req.headers['user-agent']
      };

      const { session, user } = await authService.refreshToken(refresh_token, fingerprint);

      res.status(200).json({
        success: true,
        data: {
          token: session.access_token,
          refresh_token: session.refresh_token,
          user
        }
      });
    }),

    logout: asyncHandler(async (req, res) => {
      // req.user terisi dari authMiddleware jika token valid
      // req.body.refresh_token bisa dikirim dari frontend jika ingin mencabut refresh token juga
      const userId = req.user?.id;
      const refreshToken = req.body.refresh_token;

      await authService.logoutUser(userId, refreshToken);

      res.status(200).json({
        success: true,
        message: "Anda telah berhasil Logout.",
      });
    }),

    forgotPassword: asyncHandler(async (req, res) => {
      const { email } = req.body;
      const result = await authService.forgotPassword(email);
      res.status(200).json({ success: true, message: result.message });
    }),

    resetPassword: asyncHandler(async (req, res) => {
      // Kami mengharapkan token dikirim melalui body
      const { token, newPassword } = req.body;
      const result = await authService.resetPassword(token, newPassword);
      res.status(200).json({ success: true, message: result.message });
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
