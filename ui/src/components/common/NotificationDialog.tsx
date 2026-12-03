// Professional Notification Dialog Component
import React from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
  Box,
  Alert,
  AlertTitle,
} from '@mui/material';
import {
  CheckCircle,
  Error,
  Warning,
  Info,
} from '@mui/icons-material';

interface NotificationDialogProps {
  open: boolean;
  onClose: () => void;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  message: string;
  details?: string;
  /**
   * Blockchain transaction id of the write being reported. Shown in
   * short form (full id on hover) so the user can see the write
   * landed on the ledger. Omitted when the API returned no id.
   */
  txId?: string;
}

export const NotificationDialog: React.FC<NotificationDialogProps> = ({
  open,
  onClose,
  type,
  title,
  message,
  details,
  txId,
}) => {
  const config = {
    success: {
      icon: <CheckCircle sx={{ fontSize: 24 }} />,
      color: '#4caf50',
      bgcolor: '#e8f5e9',
    },
    error: {
      icon: <Error sx={{ fontSize: 24 }} />,
      color: '#f44336',
      bgcolor: '#ffebee',
    },
    warning: {
      icon: <Warning sx={{ fontSize: 24 }} />,
      color: '#ff9800',
      bgcolor: '#fff3e0',
    },
    info: {
      icon: <Info sx={{ fontSize: 24 }} />,
      color: '#2196f3',
      bgcolor: '#e3f2fd',
    },
  };

  const currentConfig = config[type];

  return (
    <Dialog 
      open={open} 
      onClose={onClose} 
      maxWidth="sm" 
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 2,
        },
      }}
    >
      <DialogTitle sx={{ px: 2, py: 1.25 }}>
        <Box display="flex" alignItems="center" gap={2}>
          <Box
            sx={{
              color: currentConfig.color,
              bgcolor: currentConfig.bgcolor,
              borderRadius: '50%',
              width: 32,
              height: 32,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {currentConfig.icon}
          </Box>
          <Typography variant="subtitle1" fontWeight={600}>
            {title}
          </Typography>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 2, pt: 1.25 }}>
        <Alert severity={type} variant="outlined" sx={{ mb: details || txId ? 2 : 0 }}>
          <AlertTitle sx={{ fontWeight: 600 }}>{message}</AlertTitle>
          {details && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              {details}
            </Typography>
          )}
          {txId && (
            <Typography
              variant="body2"
              sx={{ mt: 1, fontFamily: 'monospace', wordBreak: 'break-all' }}
              title={txId}
            >
              Blockchain TX: {txId.length > 12 ? `${txId.substring(0, 12)}…` : txId}
            </Typography>
          )}
        </Alert>
      </DialogContent>

      <DialogActions sx={{ px: 2, py: 1.25, bgcolor: '#f5f5f5', borderTop: '1px solid #e0e0e0', '& .MuiButton-root': { minHeight: 32, textTransform: 'none' } }}>
        <Button 
          onClick={onClose} 
          variant="contained"
          sx={{
            bgcolor: currentConfig.color,
            '&:hover': {
              bgcolor: currentConfig.color,
              filter: 'brightness(0.9)',
            },
          }}
        >
          OK
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default NotificationDialog;
