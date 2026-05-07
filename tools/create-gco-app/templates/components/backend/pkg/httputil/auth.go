package httputil

import (
	"context"
	"net/http"
	"strings"
)

type contextKey string

const claimsContextKey contextKey = "auth_claims"

// Claims holds the decoded JWT claims injected into the request context.
// This is a placeholder — full OIDC/JWKS implementation is deferred to auth provider setup.
type Claims struct {
	Subject string `json:"sub"`
	Email   string `json:"email"`
}

// AuthMiddleware extracts the Bearer token from the Authorization header
// and injects placeholder Claims into the request context.
// This is a skeleton — full token verification via coreos/go-oidc is deferred.
func AuthMiddleware() Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token := extractBearer(r)
			if token == "" {
				WriteJSON(w, http.StatusUnauthorized, ErrorResponse{
					Error:  "Unauthorized",
					Detail: "missing bearer token",
				})
				return
			}

			// Placeholder: in production, verify token with OIDC verifier and extract real claims.
			claims := Claims{Subject: "placeholder"}
			ctx := context.WithValue(r.Context(), claimsContextKey, claims)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// ClaimsFromContext retrieves the auth Claims from the request context.
// Returns zero-value Claims and false if not present.
func ClaimsFromContext(ctx context.Context) (Claims, bool) {
	claims, ok := ctx.Value(claimsContextKey).(Claims)
	return claims, ok
}

func extractBearer(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return ""
	}

	return strings.TrimPrefix(auth, "Bearer ")
}
