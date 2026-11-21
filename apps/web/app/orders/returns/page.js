import AdminClientWrapper from "../../../components/AdminClientWrapper";

export const metadata = {
  title: "Returns & RMA",
  description: "Returns management, QC restock inspection, refunds, and replacement exchanges",
};

export default function ReturnsRmaPage() {
  return <AdminClientWrapper initialSection="Returns & RMA" />;
}
