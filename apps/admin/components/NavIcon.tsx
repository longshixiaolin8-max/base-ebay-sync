import type { SVGProps } from "react";
import type { NavIconKey } from "@/lib/nav";
import {
  ActivityIcon,
  AlertIcon,
  BoxIcon,
  CameraIcon,
  CartIcon,
  ChartIcon,
  ClockIcon,
  CoinIcon,
  DashboardIcon,
  DatabaseIcon,
  FileIcon,
  PlugIcon,
  ShieldIcon,
  SparkleIcon,
  StoreIcon,
  SyncIcon,
  TagIcon,
} from "@/components/icons";

const ICONS: Record<NavIconKey, (p: SVGProps<SVGSVGElement>) => React.JSX.Element> = {
  home: DashboardIcon,
  newListing: CameraIcon,
  review: ClockIcon,
  products: BoxIcon,
  orders: CartIcon,
  analytics: ChartIcon,
  autoPublish: SparkleIcon,
  templates: TagIcon,
  connect: PlugIcon,
  billing: CoinIcon,
  sync: SyncIcon,
  inventory: ShieldIcon,
  commerce: StoreIcon,
  errors: AlertIcon,
  health: ActivityIcon,
  audit: FileIcon,
  ops: DatabaseIcon,
};

export function NavIcon({ name, ...props }: { name: NavIconKey } & SVGProps<SVGSVGElement>) {
  const Icon = ICONS[name];
  return <Icon {...props} />;
}
