import React from "react";
import { useTranslations } from "use-intl/react";
import { Badge, type BadgeSize } from "../Badge";

/**
 * A circuit one of the players built for LibreCorsa (track-registry `community`), beside its grade: the icon and the
 * azure outline of the Circuit creator badge its maker wears (DriverBadges.tsx), and the maker's driver name
 */
export const CommunityBadge: React.FC<{ maker: string; size?: BadgeSize; className?: string }> = ({ maker, size = "md", className = "" }) => {
  const tx = useTranslations("game.circuitCommunity");
  const common = useTranslations("common.badges");
  const description = tx("detail");
  return (
    <Badge tone={{ color: "azure" }} variant="outline" size={size} icon="circuitCreator" title={description} className={`max-w-full min-w-0 overflow-hidden ${className}`}>
      <span className="truncate py-0.5 leading-none">
        {tx("badge")} <span aria-hidden>·</span> <bdi className="normal-case">{maker}</bdi>
      </span>
      <span className="sr-only">{common("qualityDescription", { description })}</span>
    </Badge>
  );
};
