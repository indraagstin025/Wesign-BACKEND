import { jest } from "@jest/globals";
import express from "express";
import request from "supertest";
import userRoutes from "../../../src/routes/userRoutes.js";

const protectedEndpoints = [
  ["get", "/api/users/me"],
  ["put", "/api/users/me"],
  ["get", "/api/users/me/quota"],
  ["get", "/api/users/me/pictures"],
  ["delete", "/api/users/me/pictures/11111111-1111-4111-8111-111111111111"],
  ["patch", "/api/users/me/tour-progress"],
  ["post", "/api/users/reports"],
];

const buildApp = () => {
  const controller = Object.fromEntries(
    [
      "getMyProfile",
      "updateMyProfile",
      "getMyQuota",
      "getProfilePictures",
      "deleteProfilePicture",
      "updateTourProgress",
      "createReport",
    ].map((name) => [name, (_req, res) => res.status(200).json({ ok: true })]),
  );
  const adminController = { getAllUsers: (_req, res) => res.status(200).json({ ok: true }) };

  const app = express();
  app.use(express.json());
  app.use("/api/users", userRoutes(controller, adminController));
  app.use((error, _req, res, _next) => {
    res.status(error.statusCode || 500).json({ code: error.code || "INTERNAL_ERROR" });
  });
  return app;
};

describe("userRoutes - guard autentikasi", () => {
  const app = buildApp();

  it.each(protectedEndpoints)(
    "menolak %s %s tanpa token",
    async (method, path) => {
      const response = await request(app)[method](path);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe("MISSING_TOKEN");
    },
  );

  it("menolak Bearer token yang tidak valid", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await request(app)
        .get("/api/users/me")
        .set("Authorization", "Bearer token-tidak-valid");

      expect(response.status).toBe(401);
      expect(response.body.code).toBe("INVALID_TOKEN");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
