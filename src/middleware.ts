import { withAuth } from "next-auth/middleware";

/** Routes authenticated by CRON_SECRET bearer token instead of a user session. */
const CRON_ROUTES = ["/api/export/backup"];

export default withAuth({
    pages: {
        signIn: "/login",
    },
    callbacks: {
        authorized: ({ req, token }) => {
            if (CRON_ROUTES.includes(req.nextUrl.pathname)) return true;
            return Boolean(token);
        },
    },
});

export const config = {
    matcher: [
        "/dashboard/:path*",
        "/api/export/:path*",
        "/api/import/:path*",
        "/api/templates/:path*",
    ],
};
