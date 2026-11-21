import AdminClientWrapper from "../../components/AdminClientWrapper";

export const metadata = {
  title: "Events",
  description: "Meta Pixel & Conversions API telemetry and webhook logs",
};

export default function EventsPage() {
  return <AdminClientWrapper initialSection="Events" />;
}
