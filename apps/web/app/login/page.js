import AuthPortal from "../../components/auth/AuthPortal";

export const metadata = {
  title: "Sign In",
  description: "Sign in to your CommerceOS workspace.",
};

export default function LoginPage() {
  return <AuthPortal initialMode="login" />;
}
