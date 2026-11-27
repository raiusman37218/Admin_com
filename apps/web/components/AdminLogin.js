"use client";

import AuthPortal from "./auth/AuthPortal";

export default function AdminLogin() {
  return <AuthPortal initialMode="login" stayOnRoute />;
}
