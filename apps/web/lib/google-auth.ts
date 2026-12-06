// Shared by app/api/auth/google (sends you to Google) and its callback (Google sends you back).
export const COOKIE = "relay_google";
export const COOKIE_PATH = "/api/auth/google";
export const callbackUrl = (req: Request) => `${new URL(req.url).origin}/api/auth/google/callback`;
export const safeNext = (n: string | null | undefined) => (n?.startsWith("/") && !n.startsWith("//") ? n : "/projects");
