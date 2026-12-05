/**
 * Standalone test to verify blockchain data fetching works
 * 
 * Run this in browser console (F12) to test CouchDB access
 * 
 * Usage:
 *   1. Open browser console (F12)
 *   2. Copy and paste this entire code
 *   3. Run: await testBlockchainDataFetch()
 */

async function testBlockchainDataFetch() {
  console.log('='.repeat(80));
  console.log('🧪 Testing Blockchain Data Fetch');
  console.log('='.repeat(80));
  
  // Test 1: Authenticated API access
  console.log('\n📊 Test 1: Authenticated Forex API Query');
  console.log('-'.repeat(80));
  
  try {
    const token = localStorage.getItem('authToken');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetch('http://localhost:3001/api/v1/banking/forex', {
      method: 'GET',
      credentials: 'include',
      headers
    });
    
    if (!response.ok) {
      console.error('❌ API query failed:', response.status, response.statusText);
      const text = await response.text();
      console.error('Response:', text);
      return;
    }
    
    const result = await response.json();
    if (!result.success || !Array.isArray(result.data)) {
      throw new Error(result.error?.message || 'Invalid forex API response');
    }
    const forex = result.data;
    console.log(`✅ Authenticated API query successful`);
    console.log(`   FOREX records found: ${forex.length}`);
    console.log('');
    
    if (forex.length === 0) {
      console.warn('⚠️  No forex records found in blockchain');
      return;
    }
    
    // Display forex records
    console.log('📋 Forex Records:');
    console.log('');
    
    forex.forEach((doc, index) => {
      console.log(`${index + 1}. Forex ID: ${doc.forexId}`);
      console.log(`   Status: ${doc.status}`);
      console.log(`   Exporter: ${doc.exporterId}`);
      console.log(`   Requested: $${doc.requestedAmount?.toLocaleString()} ${doc.currency}`);
      console.log(`   Allocated: $${doc.allocatedAmount?.toLocaleString()} ${doc.currency}`);
      console.log(`   Exchange Rate: ${doc.exchangeRate} ETB/USD`);
      console.log(`   LC ID: ${doc.lcId || 'Not assigned'}`);
      console.log(`   Created: ${new Date(doc.createdAt).toLocaleString()}`);
      console.log('');
    });
    
    // Test 2: Check if UI state has data
    console.log('📊 Test 2: Checking UI State');
    console.log('-'.repeat(80));
    
    // Try to find React root and check forex state
    const reactRoot = document.querySelector('#root');
    if (reactRoot && reactRoot._reactRootContainer) {
      console.log('✅ React app found');
      console.log('⚠️  Note: React state inspection requires React DevTools');
      console.log('   Install: https://chrome.google.com/webstore/detail/react-developer-tools/fmkadmapgofadopljbjfkapdkoienihi');
    } else {
      console.log('ℹ️  React root found but state cannot be inspected without DevTools');
    }
    
    console.log('');
    console.log('='.repeat(80));
    console.log('✅ Test Complete');
    console.log('='.repeat(80));
    console.log('');
    console.log('📋 Summary:');
    console.log(`   - Authenticated API accessible: YES`);
    console.log(`   - Forex records in blockchain: ${forex.length}`);
    console.log(`   - Data structure valid: YES`);
    console.log('');
    console.log('🔍 Next Steps:');
    console.log('   1. If you see forex records above but not in UI:');
    console.log('      → Restart UI dev server (Ctrl+C then npm start)');
    console.log('   2. If no forex records shown above:');
    console.log('      → Create a test forex allocation first');
    console.log('   3. Check browser console for errors');
    console.log('');
    
    return {
      success: true,
      forexCount: forex.length,
      forex
    };
    
  } catch (error) {
    console.error('❌ Test failed:', error.message);
    console.error('');
    console.error('Check that the API is running and you are signed in to the UI.');
    console.error('');
    console.error('Full error:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Auto-run if in browser console
if (typeof window !== 'undefined') {
  console.log('📦 Blockchain data fetch test loaded');
  console.log('Run: await testBlockchainDataFetch()');
}
