@echo off
echo ========================================
echo WB19 高频模拟交易监控系统 - 快速启动
echo ========================================
echo.

echo [1/3] 检查Redis服务...
redis-cli ping >nul 2>&1
if %errorlevel% neq 0 (
    echo [警告] 未检测到Redis服务，请先启动Redis
    echo 如果使用Docker，请运行: docker run -d -p 6379:6379 redis
    echo.
) else (
    echo [OK] Redis服务运行正常
    echo.
)

echo [2/3] 安装依赖...
call npm run install:all
if %errorlevel% neq 0 (
    echo [错误] 依赖安装失败
    pause
    exit /b 1
)

echo [3/3] 编译共享模块...
call npm run build:shared
if %errorlevel% neq 0 (
    echo [错误] 编译失败
    pause
    exit /b 1
)

echo.
echo ========================================
echo 安装完成！现在可以启动服务了
echo ========================================
echo.
echo 请分别在5个不同的终端中运行以下命令：
echo.
echo 终端1 - 网络接包模块:
echo   cd ingestion-service
echo   npm run dev
echo.
echo 终端2 - 指标计算引擎:
echo   cd calculation-engine
echo   npm run dev
echo.
echo 终端3 - 结果存储模块:
echo   cd storage-service
echo   npm run dev
echo.
echo 终端4 - 监控大盘:
echo   cd dashboard
echo   npm start
echo.
echo 终端5 - 数据流模拟器:
echo   cd simulator
echo   npm run dev -- -o 50 -t 30 -k 10
echo.
echo 然后访问: http://localhost:3000
echo.
pause
