import React, { useState } from 'react';
import { Button, IconButton, Tooltip, CircularProgress } from '@mui/material';
import { Download, FileDownload } from '@mui/icons-material';
import { CertificateData, downloadCertificate, getCertificateFilename } from '@/utils/certificateGenerator';

interface CertificateDownloadButtonProps {
  data: CertificateData;
  variant?: 'button' | 'icon';
  size?: 'small' | 'medium' | 'large';
  label?: string;
  disabled?: boolean;
  fullWidth?: boolean;
}

const CertificateDownloadButton: React.FC<CertificateDownloadButtonProps> = ({
  data,
  variant = 'button',
  size = 'medium',
  label = 'Download Certificate',
  disabled = false,
  fullWidth = false,
}) => {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    try {
      setDownloading(true);
      await downloadCertificate(data);
    } catch (error) {
      console.error('Download failed:', error);
      alert(error instanceof Error ? error.message : 'Failed to download certificate. Please try again.');
    } finally {
      setDownloading(false);
    }
  };

  if (variant === 'icon') {
    return (
      <Tooltip title={label} arrow>
        <span>
          <IconButton
            size={size}
            onClick={handleDownload}
            disabled={disabled || downloading}
            color="primary"
          >
            {downloading ? (
              <CircularProgress size={20} />
            ) : (
              <FileDownload />
            )}
          </IconButton>
        </span>
      </Tooltip>
    );
  }

  return (
    <Button
      variant="contained"
      size={size}
      startIcon={downloading ? <CircularProgress size={16} color="inherit" /> : <Download />}
      onClick={handleDownload}
      disabled={disabled || downloading}
      fullWidth={fullWidth}
      sx={{
        bgcolor: '#078930',
        '&:hover': {
          bgcolor: '#056820',
        },
      }}
    >
      {downloading ? 'Generating...' : label}
    </Button>
  );
};

export default CertificateDownloadButton;
