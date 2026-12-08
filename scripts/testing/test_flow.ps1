# Test registration
$body = @{name="Test User"; email="testflow@test.com"; password="Password123"} | ConvertTo-Json
$params = @{
    method = 'POST'
    uri = "http://localhost:3000/user/signup"
    body = $body
    contentType = "application/json"
}
$regResult = Invoke-RestMethod @params
Write-Host "REGISTRATION: $($regResult.message)" -ForegroundColor Green
$setCookie = $regResult."Set-Cookie"
$cookieParts = $setCookie -split ';'
$cookie = $cookieParts[0]
Write-Host "Cookie set: $cookie" -ForegroundColor Green

# Test login
$loginBody = @{email="testflow@test.com"; password="Password123"} | ConvertTo-Json
$loginParams = @{
    method = 'POST'
    uri = "http://localhost:3000/user/login"
    body = $loginBody
    contentType = "application/json"
}
$loginResult = Invoke-RestMethod @loginParams
Write-Host "LOGIN: $($loginResult.message)" -ForegroundColor Green
$loginSetCookie = $loginResult."Set-Cookie"
$loginCookieParts = $loginSetCookie -split ';'
$loginCookie = $loginCookieParts[0]
Write-Host "Login cookie set: $loginCookie" -ForegroundColor Green

# Test premium checkout (using the cookie from login)
$checkoutBody = @{} | ConvertTo-Json
$checkoutParams = @{
    method = 'POST'
    uri = "http://localhost:3000/api/premium/checkout"
    body = $checkoutBody
    contentType = "application/json"
}
$checkoutParams.Cookie = $loginCookie
$checkoutResult = Invoke-RestMethod @checkoutParams
Write-Host "CHECKOUT: $($checkoutResult.message)" -ForegroundColor Green
if ($checkoutResult.orderStatus) {
    Write-Host "Order status: $($checkoutResult.orderStatus)" -ForegroundColor Green
}
