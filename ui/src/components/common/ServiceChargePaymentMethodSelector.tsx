import React from 'react';
import { AccountBalance } from '@mui/icons-material';
import { Box, FormControlLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material';

export type ServiceChargePaymentMethod = 'BANK_TRANSFER' | 'CBE_BIRR_USSD' | 'MOBILE_BANKING_MOCK';

interface ServiceChargePaymentMethodSelectorProps {
  value: ServiceChargePaymentMethod;
  onChange: (value: ServiceChargePaymentMethod) => void;
  cbeBirrEnabled: boolean;
  mobileBankingEnabled: boolean;
}

export default function ServiceChargePaymentMethodSelector({
  value,
  onChange,
  cbeBirrEnabled,
  mobileBankingEnabled,
}: ServiceChargePaymentMethodSelectorProps) {
  const methods = [
    {
      value: 'BANK_TRANSFER' as const,
      label: 'Bank transfer',
      image: (
        <AccountBalance sx={{ fontSize: 36, color: 'primary.main' }} />
      ),
    },
    ...(cbeBirrEnabled
      ? [{
          value: 'CBE_BIRR_USSD' as const,
          label: 'CBE Birr USSD (simulation only)',
          image: (
            <Box
              component="img"
              src="/logo/cbe-birr.svg"
              alt=""
              sx={{ width: 92, height: 52, objectFit: 'contain' }}
            />
          ),
        }]
      : []),
    ...(mobileBankingEnabled
      ? [{
          value: 'MOBILE_BANKING_MOCK' as const,
          label: 'Mobile banking (mock)',
          image: (
            <Box
              component="img"
              src="/logo/cbe.png"
              alt=""
              sx={{ width: 120, height: 48, objectFit: 'contain' }}
            />
          ),
        }]
      : []),
  ];

  return (
    <RadioGroup
      aria-label="Choose a payment method"
      value={value}
      onChange={(event) => onChange(event.target.value as ServiceChargePaymentMethod)}
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
        gap: 1,
      }}
    >
      {methods.map((method) => {
        const selected = value === method.value;
        return (
          <FormControlLabel
            key={method.value}
            value={method.value}
            control={<Radio size="small" sx={{ position: 'absolute', top: 8, right: 8, p: 0.5 }} />}
            label={(
              <Stack spacing={1} alignItems="center" justifyContent="center" sx={{ width: '100%', minWidth: 0, py: 0.5 }}>
                <Box
                  sx={{
                    width: 136,
                    height: 64,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    bgcolor: 'common.white',
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 2,
                    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
                  }}
                >
                  {method.image}
                </Box>
                <Typography variant="subtitle2" fontWeight={700} textAlign="center" sx={{ lineHeight: 1.25 }}>
                  {method.label}
                </Typography>
              </Stack>
            )}
            sx={{
              m: 0,
              position: 'relative',
              minHeight: 132,
              width: '100%',
              p: 1.5,
              border: selected ? '2px solid' : '1px solid',
              borderColor: selected ? 'primary.main' : 'divider',
              borderRadius: 3,
              bgcolor: selected ? 'action.selected' : 'background.paper',
              alignItems: 'stretch',
              justifyContent: 'center',
              transition: 'border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease, transform 160ms ease',
              '& .MuiFormControlLabel-label': { width: '100%' },
              '&:hover': {
                borderColor: 'primary.main',
                bgcolor: 'action.hover',
                boxShadow: 2,
                transform: 'translateY(-2px)',
              },
              '&:focus-within': {
                outline: '3px solid',
                outlineColor: 'action.focus',
                outlineOffset: 2,
              },
            }}
          />
        );
      })}
    </RadioGroup>
  );
}
