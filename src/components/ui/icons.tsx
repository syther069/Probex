// One icon family for the app shell (Iconoir, as on Notara), one stroke weight, sized in px.
// Shell, wallet and profile code import from here, never from iconoir-react directly, so the look stays consistent.
// Pages not yet moved over still use lucide-react; both draw 24px outline icons, so they sit together.
import type { ComponentType, SVGProps } from 'react';
import {
  Activity as IActivity, ArrowUpRight as IArrowUpRight, Book as IBook, ChatLines as IChatLines, Check as ICheck, CheckCircle as ICheckCircle, ClipboardCheck as IClipboardCheck, Code as ICode, Coins as ICoins, Compass as ICompass,
  Copy as ICopy, EditPencil, Github as IGithub, Globe as IGlobe, GraphUp, HalfMoon, HelpCircle as IHelpCircle,
  InfoCircle, Journal as IJournal, Lifebelt, LogOut as ILogOut, Menu as IMenu, MoreHoriz as IMoreHoriz, NavArrowDown, NavArrowRight,
  Plus as IPlus, ProfileCircle, Refresh, Search as ISearch, ShieldCheck as IShieldCheck, SidebarCollapse as ISidebarCollapse,
  SidebarExpand as ISidebarExpand, Sparks as ISparks, StatsReport, SunLight, Trophy as ITrophy, ViewGrid,
  Wallet as IWallet, WarningTriangle, Xmark,
} from 'iconoir-react';

export type IconProps = Omit<SVGProps<SVGSVGElement>, 'ref'> & { size?: number; strokeWidth?: number };
export type Icon = ComponentType<IconProps>;

function icon(Svg: ComponentType<SVGProps<SVGSVGElement>>): Icon {
  function Wrapped({ size = 18, strokeWidth = 1.7, ...rest }: IconProps) {
    return <Svg aria-hidden width={size} height={size} strokeWidth={strokeWidth} {...rest} />;
  }
  Wrapped.displayName = Svg.displayName ?? 'Icon';
  return Wrapped;
}

export const Activity = icon(IActivity);
export const Analytics = icon(StatsReport);
export const ArrowUpRight = icon(IArrowUpRight);
export const Book = icon(IBook);
export const ChatLines = icon(IChatLines);
export const Check = icon(ICheck);
export const CheckCircle = icon(ICheckCircle);
export const ChevronDown = icon(NavArrowDown);
export const ChevronRight = icon(NavArrowRight);
export const ClipboardCheck = icon(IClipboardCheck);
export const Code = icon(ICode);
export const Coins = icon(ICoins);
export const Compass = icon(ICompass);
export const Copy = icon(ICopy);
export const Github = icon(IGithub);
export const Globe = icon(IGlobe);
export const Grid = icon(ViewGrid);
export const HelpCircle = icon(IHelpCircle);
export const Info = icon(InfoCircle);
export const Journal = icon(IJournal);
export const LifeBuoy = icon(Lifebelt);
export const LogOut = icon(ILogOut);
export const Menu = icon(IMenu);
export const Moon = icon(HalfMoon);
export const MoreHoriz = icon(IMoreHoriz);
export const Pencil = icon(EditPencil);
export const Plus = icon(IPlus);
export const RefreshCw = icon(Refresh);
export const Search = icon(ISearch);
export const ShieldCheck = icon(IShieldCheck);
export const SidebarCollapse = icon(ISidebarCollapse);
export const SidebarExpand = icon(ISidebarExpand);
export const Sparks = icon(ISparks);
export const Sun = icon(SunLight);
export const Trend = icon(GraphUp);
export const TriangleAlert = icon(WarningTriangle);
export const Trophy = icon(ITrophy);
export const User = icon(ProfileCircle);
export const Wallet = icon(IWallet);
export const X = icon(Xmark);
