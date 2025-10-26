import csv
import os
import subprocess
from urllib.parse import urlparse
from datetime import datetime

# Read the CSV file with cp1251 encoding
with open('../inbox.csv', 'r', encoding='cp1251') as csvfile:
    reader = csv.reader(csvfile, delimiter=';')
    rows = list(reader)

# Create the download directory if it doesn't exist
current_date = datetime.now().strftime('%Y_%m_%d')
download_dir = f'../temp/{current_date}/downloaded'
os.makedirs(download_dir, exist_ok=True)

# Add the new column header for file paths
header = rows[0]
header.append('FilePath')

# Process each row (skip header) and immediately write to output file
with open('../downloads.csv', 'w', newline='', encoding='cp1251') as csvfile:
    writer = csv.writer(csvfile, delimiter=';')
    # Write the header row first
    writer.writerow(header)
    
    # Process each row (skip header)
    for i in range(1, len(rows)):
        row = rows[i]
        url = row[0]  # URL is in the first column
        sku = row[1] # SKU is in the second column
        
        # Parse the URL to get the page name
        parsed_url = urlparse(url)
        page_name = os.path.basename(parsed_url.path.rstrip('/'))
        
        # Create the output file path
        output_file = os.path.join(download_dir, f"{page_name}.html").replace('\\', '/')
        
        # Download the page using curl
        subprocess.run(['curl', '-o', output_file, url], check=True)
        
        # Add the file path to the row
        row.append(output_file)
        
        # Write the updated row to the output file immediately
        writer.writerow(row)