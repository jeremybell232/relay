import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";

// Keeps the Supabase session fresh: refreshes it once per navigation and writes the
// new cookies onto the response, so pages and API routes see a valid user.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  if (!env.supabaseUrl) return response;
  const supabase = createServerClient(env.supabaseUrl, env.supabaseAnonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list, headers) {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
        for (const [k, v] of Object.entries(headers || {})) response.headers.set(k, v as string);
      },
    },
  });
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  // Not for static files or the canvas's own scripts.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon\\.svg|apple-icon|canvas\\.|camera\\.js|core/|landing/).*)"],
};
