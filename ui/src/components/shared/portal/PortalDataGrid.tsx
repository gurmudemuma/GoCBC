// PortalDataGrid — the standard MUI X DataGrid.
// Unifies the per-portal grids (NBE's black/gold CBE headers, Exporter's
// per-section orange/blue tints, Customs' light-blue border-crossing
// header, Shipping's unstyled grid): one header treatment — a light
// brand tint, bold 13px headers, a brand-tinted bottom border — with
// subtle brand hover. All DataGrid props (rows, columns, getRowId,
// loading, pagination model, autoHeight, …) pass straight through, so
// this is a presentation-only swap.
import React from 'react';
import { alpha } from '@mui/material';
import { DataGrid, DataGridProps } from '@mui/x-data-grid';
import { getPortalBrand, PortalOrgKey } from './PortalBrand';

export type PortalDataGridProps = DataGridProps & { brand: PortalOrgKey };

export const PortalDataGrid: React.FC<PortalDataGridProps> = (props) => {
  const { brand, sx, pageSizeOptions, pagination, paginationMode, hideFooter, hideFooterPagination, ...rest } = props;
  const b = getPortalBrand(brand);
  return (
    <DataGrid
      pagination={pagination ?? true}
      paginationMode={paginationMode ?? 'client'}
      hideFooter={hideFooter ?? false}
      hideFooterPagination={hideFooterPagination ?? false}
      pageSizeOptions={pageSizeOptions ?? [10, 25, 50]}
      {...rest}
      sx={{
        width: '100%',
        minWidth: 0,
        border: '1px solid #e3e7ee',
        borderRadius: 2,
        backgroundColor: '#fff',
        '& .MuiDataGrid-columnHeaders': {
          backgroundColor: alpha(b.primary, 0.08),
          fontWeight: 700,
          fontSize: '13px',
          borderBottom: `1px solid ${alpha(b.primary, 0.24)}`,
        },
        '& .MuiDataGrid-columnHeaderTitle': {
          fontWeight: 700,
          letterSpacing: '0.01em',
        },
        '& .MuiDataGrid-columnSeparator': {
          color: alpha('#7a8699', 0.35),
        },
        '& .MuiDataGrid-cell': {
          borderBottom: '1px solid #eef2f7',
          fontSize: '0.875rem',
        },
        '& .MuiDataGrid-row:nth-of-type(even)': {
          backgroundColor: '#fcfdff',
        },
        '& .MuiDataGrid-row:hover': {
          backgroundColor: alpha(b.primary, 0.05),
        },
        '& .MuiDataGrid-footerContainer': {
          borderTop: '1px solid #e6ebf2',
          backgroundColor: '#fff',
          minHeight: 52,
        },
        '& .MuiTablePagination-root': {
          fontSize: '0.8125rem',
        },
        '& .MuiDataGrid-cell:focus, & .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-cell:focus-within, & .MuiDataGrid-columnHeader:focus-within': {
          outline: 'none',
        },
        ...(sx as object),
      }}
    />
  );
};

export default PortalDataGrid;
