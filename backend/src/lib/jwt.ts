import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";

// jwtid makes every token unique. Without it, two tokens for the same user in
// the same second are byte-identical and collide on RefreshToken.tokenHash.
export const generateAccessToken = (userId: string) =>
  jwt.sign({ userId }, process.env.ACCESS_TOKEN_SECRET!, {
    expiresIn: "15m",
    jwtid: randomUUID(),
  });

export const generateRefreshToken = (userId: string) =>
  jwt.sign({ userId }, process.env.REFRESH_TOKEN_SECRET!, {
    expiresIn: "7d",
    jwtid: randomUUID(),
  });
