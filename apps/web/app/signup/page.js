import AuthPortal from "../../components/auth/AuthPortal";

export const metadata = {
  title: "Create Workspace",
  description: "Create a new CommerceOS brand workspace and primary store.",
};

export default function SignupPage() {
  return <AuthPortal initialMode="register" />;
}
