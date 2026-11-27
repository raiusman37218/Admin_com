import CheckoutLinkPage from "../../../components/storefront/CheckoutLinkPage";

export const metadata = {
  title: "Express Checkout",
  description: "Complete your verified order via CommerceOS Express Checkout.",
  robots: { index: false, follow: false },
};

export default async function PayTokenPage({ params }) {
  const resolved = await params;
  return <CheckoutLinkPage token={resolved?.token || ""} />;
}
