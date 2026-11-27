import HostedStorefront from "../../../components/storefront/HostedStorefront";

export const metadata = {
  title: "Storefront",
  description: "Shop direct from this CommerceOS brand storefront.",
};

export default async function StorefrontPage({ params }) {
  const resolved = await params;
  return <HostedStorefront storeSlug={resolved?.storeSlug || ""} />;
}
