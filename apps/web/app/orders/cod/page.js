import AdminClientWrapper from "../../../components/AdminClientWrapper";

export const metadata = {
  title: "COD Confirmation Queue",
  description: "Cash on Delivery risk scoring, buyer verification, and messaging channels",
};

export default function CodQueuePage() {
  return <AdminClientWrapper initialSection="COD Queue" />;
}
