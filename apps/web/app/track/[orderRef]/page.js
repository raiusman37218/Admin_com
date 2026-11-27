import OrderTrackingPortal from "../../../components/storefront/OrderTrackingPortal";

export const metadata = {
  title: "Order Tracking",
  description: "Live courier and order milestone tracking.",
};

export default async function TrackOrderRefPage({ params }) {
  const resolved = await params;
  return <OrderTrackingPortal initialOrderRef={decodeURIComponent(resolved?.orderRef || "")} />;
}
