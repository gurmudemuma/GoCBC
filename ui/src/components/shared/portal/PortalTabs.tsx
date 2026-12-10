// PortalTabs — the standard tab bar (+ optional sub-tabs) and tab panel.
// Unifies the per-portal MUI Tabs copies: same height, typography, brand
// selected colour and 3px indicator everywhere. Three sizes:
//  - 'standard': the normal tab bar (minHeight 48, 0.95rem)
//  - 'parent':   Banks-style parent bar (fullWidth, minHeight 70, 1rem, bold,
//    selected tab gets a white background + 3px bottom border, no indicator)
//  - 'child':    second-level bar (scrollable, minHeight 56, 0.875rem)
// Panels use the same helper every portal already had locally:
// a hidden <div> wrapping <Box sx={{ p: 3 }}>.
//
// Long tab bars scroll instead of squeezing, and bars with more than three
// tabs also scroll on narrow screens. Labels stay on one line at every width.
import React from 'react';
import { Box, Tab, Tabs, alpha, useMediaQuery, useTheme } from '@mui/material';
import { getPortalBrand, PortalOrgKey } from './PortalBrand';

export interface PortalTabDef {
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  /** Explicit tab value; defaults to the tab's index. */
  value?: number;
}

export interface PortalTabBarProps {
  brand: PortalOrgKey;
  value: number;
  onChange: (event: React.SyntheticEvent, value: number) => void;
  tabs: PortalTabDef[];
  variant?: 'standard' | 'parent' | 'child';
  /** Scrollable with auto scroll buttons (default false = standard variant). */
  scrollable?: boolean;
  /** Stretch tabs to fill the full width (ECTA / Customs pattern). */
  fullWidth?: boolean;
}

export const PortalTabBar: React.FC<PortalTabBarProps> = ({
  brand,
  value,
  onChange,
  tabs,
  variant = 'standard',
  scrollable = false,
  fullWidth = false,
}) => {
  const b = getPortalBrand(brand);
  const theme = useTheme();
  const compactScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const isParent = variant === 'parent';
  const isChild = variant === 'child';
  // Long bars scroll instead of squeezing: fullWidth with 9–11 tabs
  // crushed every label to 2–3 wrapped lines. Parents keep fullWidth
  // (4 items); the child bar was already scrollable.
  const longBar = !isParent && tabs.length > 6;
  const compactBar = compactScreen && tabs.length > 3;
  const useScrollable = scrollable || longBar || compactBar;
  const useFullWidth = !compactBar && (isParent || (fullWidth && !longBar));
  const orderedTabs = tabs
    .map((tab, idx) => ({ tab, resolvedValue: tab.value ?? idx, originalIndex: idx }))
    .sort((a, b) => {
      const byValue = a.resolvedValue - b.resolvedValue;
      if (byValue !== 0) return byValue;
      return a.originalIndex - b.originalIndex;
    });
  return (
    <Tabs
      value={value}
      onChange={onChange}
      variant={
        useFullWidth
          ? 'fullWidth'
          : useScrollable
            ? 'scrollable'
            : 'standard'
      }
      scrollButtons={useScrollable ? 'auto' : undefined}
      allowScrollButtonsMobile={useScrollable}
      sx={{
        borderBottom: 2,
        borderColor: 'divider',
        ...(isParent ? { bgcolor: '#f5f5f5' } : {}),
        '& .MuiTab-root': {
          minHeight: { xs: isParent ? 56 : isChild ? 48 : 44, sm: isParent ? 70 : isChild ? 56 : 48 },
          textTransform: 'none',
          fontSize: { xs: isParent ? '0.85rem' : isChild ? '0.8rem' : '0.85rem', sm: isParent ? '1rem' : isChild ? '0.875rem' : '0.95rem' },
          fontWeight: 600,
          color: isParent ? '#444' : '#666',
          // One line, always: wrapped tab labels were the clearest
          // unprofessional defect on the crowded bars.
          whiteSpace: 'nowrap',
          transition: 'background-color 150ms ease, color 150ms ease',
          ...(isParent ? { px: { xs: 1.5, sm: 3 } } : {}),
          '&.Mui-selected': {
            color: b.primary,
            fontWeight: 700,
            ...(isParent
              ? { bgcolor: 'white', borderBottom: `3px solid ${b.primary}` }
              : { bgcolor: alpha(b.primary, 0.05) }),
          },
          '&:hover': {
            color: b.primary,
            ...(isParent
              ? { bgcolor: alpha(b.primary, 0.08) }
              : { bgcolor: alpha(b.primary, 0.03), opacity: 0.8 }),
          },
        },
        '& .MuiTabs-indicator': isParent
          ? { display: 'none' }
          : { height: 3, backgroundColor: b.primary, borderRadius: '3px 3px 0 0' },
      }}
    >
      {orderedTabs.map(({ tab: t, resolvedValue }, i) => (
        <Tab
          key={i}
          value={resolvedValue}
          label={t.label}
          disabled={t.disabled}
        />
      ))}
    </Tabs>
  );
};

export interface PortalTabPanelProps {
  children?: React.ReactNode;
  value: number;
  index: number;
}

export const PortalTabPanel: React.FC<PortalTabPanelProps> = ({ children, value, index }) => (
  <div role="tabpanel" hidden={value !== index}>
    {value === index && <Box sx={{ p: { xs: 1.5, sm: 2, md: 3 }, minWidth: 0 }}>{children}</Box>}
  </div>
);

export default PortalTabBar;
