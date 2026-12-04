$env:JWT_SECRET = '2xBe1bE8SQmORFdmA_O5rvOnRiPK1oLtkTj_O3lOfYiDSaDI5FTub_1DVphGIVD6'
Write-Host "Starting app with JWT_SECRET=$env:JWT_SECRET"
& 'C:\Program Files\nodejs\node.exe' 'C:\Users\abhin\Personal\sharpner-tasks\expense-tracker\app.js'
