const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

async function capturePageText() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  
  try {
    // Serve the page locally (assuming server is running on port 8765)
    await page.goto('http://localhost:8765/kronograph.htm');
    
    // Wait for the page to load
    await page.waitForTimeout(2000);
    
    // Capture all text content
    const allText = await page.evaluate(() => {
      // Get text from various elements
      const elements = {
        // Timeline area
        kgDiv: document.querySelector('#kg')?.innerText || '',
        // KeyLines chart area
        klDiv: document.querySelector('#kl')?.innerText || '',
        // Search box
        searchInput: document.querySelector('#searchInput')?.value || '',
        searchLabel: document.querySelector('#searchLabel')?.innerText || '',
        // Info panel
        aboutPanel: document.querySelector('#aboutPanel')?.innerText || '',
        // Headers and navigation
        headers: Array.from(document.querySelectorAll('header')).map(h => h.innerText).join('\n'),
        // All visible text on page
        allVisibleText: document.body.innerText
      };
      
      return elements;
    });
    
    console.log('=== Page Text Analysis ===');
    console.log('\n1. KronoGraph Timeline Area (#kg):');
    console.log(allText.kgDiv.substring(0, 500) + '...');
    
    console.log('\n2. KeyLines Chart Area (#kl):');
    console.log(allText.klDiv.substring(0, 500) + '...');
    
    console.log('\n3. Search Components:');
    console.log('Search Label:', allText.searchLabel);
    console.log('Search Input Value:', allText.searchInput);
    
    console.log('\n4. Info Panel (#aboutPanel):');
    console.log(allText.aboutPanel);
    
    console.log('\n5. Headers:');
    console.log(allText.headers);
    
    // Also check for canvas elements and their content
    const canvasInfo = await page.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      return canvases.map((canvas, i) => ({
        index: i,
        width: canvas.width,
        height: canvas.height,
        id: canvas.id || `canvas-${i}`,
        className: canvas.className,
        // Note: Canvas content cannot be directly read without OCR
        // but we can check if it's being used
        isVisible: canvas.style.display !== 'none' && 
                  canvas.style.visibility !== 'hidden' &&
                  canvas.width > 0 && canvas.height > 0
      }));
    });
    
    console.log('\n6. Canvas Elements Found:');
    canvasInfo.forEach(canvas => {
      console.log(`Canvas ${canvas.index}: ${canvas.id} (${canvas.width}x${canvas.height}) - Visible: ${canvas.isVisible}`);
    });
    
    // Save results to file
    const output = {
      timestamp: new Date().toISOString(),
      url: 'http://localhost:8765/kronograph.htm',
      textContent: allText,
      canvasInfo: canvasInfo
    };
    
    fs.writeFileSync('page-text-analysis.json', JSON.stringify(output, null, 2));
    console.log('\nResults saved to page-text-analysis.json');
    
  } catch (error) {
    console.error('Error capturing page text:', error);
  } finally {
    await browser.close();
  }
}

// Check if playwright is available
try {
  require('playwright');
  capturePageText();
} catch (error) {
  console.log('Playwright not installed. Installing...');
  // Create a simple HTTP server test instead
  const http = require('http');
  const fs = require('fs');
  
  // Simple server to test the page
  const server = http.createServer((req, res) => {
    if (req.url === '/kronograph.htm') {
      fs.readFile('kronograph.htm', 'utf8', (err, data) => {
        if (err) {
          res.writeHead(500);
          res.end('Error loading page');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(data);
      });
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  
  server.listen(8765, () => {
    console.log('Test server running on http://localhost:8765');
    console.log('Open http://localhost:8765/kronograph.htm in browser to see the page');
  });
}