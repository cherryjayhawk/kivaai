"use client";

import { usePathname } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import { ChevronRightIcon } from "lucide-react";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";

export interface NavigationItem {
  title: string;
  url: string;
  icon: LucideIcon;
  badge?: number;
  items?: { title: string; url: string }[];
}
export function NavMain({
  items,
  label = "Workspace",
}: {
  items: NavigationItem[];
  label?: string;
}) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const active =
            pathname === item.url ||
            (item.url !== "/dashboard" &&
              pathname.startsWith(item.url + "/")) ||
            !!item.items?.some((child) => pathname === child.url);
          const Icon = item.icon;
          return (
            <Collapsible
              key={`${item.url}-${active}`}
              defaultExpanded={active}
              render={(props) => <SidebarMenuItem {...props} />}
            >
              <SidebarMenuButton
                href={item.url}
                tooltip={item.title}
                isActive={active}
                aria-current={pathname === item.url ? "page" : undefined}
                onPress={() => setOpenMobile(false)}
              >
                <Icon />
                <span>{item.title}</span>
                {item.badge ? <span className="ml-auto rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] leading-none text-white">{item.badge > 99 ? '99+' : item.badge}</span> : null}
              </SidebarMenuButton>
              {item.items?.length ? (
                <>
                  <SidebarMenuAction
                    slot="trigger"
                    className="aria-expanded:rotate-90"
                    aria-label={`Buka submenu ${item.title}`}
                  >
                    <ChevronRightIcon />
                  </SidebarMenuAction>
                  <CollapsibleContent>
                    <SidebarMenuSub>
                      {item.items.map((child) => (
                        <SidebarMenuSubItem key={child.url}>
                          <SidebarMenuSubButton
                            href={child.url}
                            isActive={pathname === child.url}
                            aria-current={
                              pathname === child.url ? "page" : undefined
                            }
                            onPress={() => setOpenMobile(false)}
                          >
                            {child.title}
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))}
                    </SidebarMenuSub>
                  </CollapsibleContent>
                </>
              ) : null}
            </Collapsible>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
