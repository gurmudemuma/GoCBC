import { Box, keyframes } from '@mui/material';
import { Schedule } from '@mui/icons-material';

const rotateClock = keyframes`
  to {
    transform: rotate(360deg);
  }
`;

export default function PendingClockIcon() {
  return (
    <Box component="span" sx={{ display: 'inline-flex', color: 'primary.main' }}>
      <Schedule
        aria-hidden="true"
        sx={{
          fontSize: 28,
          animation: `${rotateClock} 1s linear infinite`,
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      />
    </Box>
  );
}
