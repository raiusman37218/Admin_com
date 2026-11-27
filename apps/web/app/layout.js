import "./admin.css";
import "./finance-overview.css";
import "./workspace-theme.css";
import StylesheetGuard from "../components/StylesheetGuard";
import { TenantProvider } from "../lib/tenantContext";

export const metadata = {
  title: {
    default: "CommerceOS — E-Commerce Management Platform",
    template: "%s | CommerceOS",
  },
  description:
    "Standalone multi-tenant e-commerce operations, inventory, courier, and finance management platform.",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#2447C5",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <StylesheetGuard />
        <TenantProvider>{children}</TenantProvider>
      </body>
    </html>
  );
}
