// 全局变量
let currentUser = null;
let token = null;

// 页面加载时检查是否已登录
document.addEventListener('DOMContentLoaded', () => {
    // 如果不是登录页，检查 token
    if (window.location.pathname !== '/' && !window.location.pathname.includes('index.html')) {
        token = localStorage.getItem('token');
        if (!token) {
            window.location.href = '/';
        } else {
            currentUser = JSON.parse(localStorage.getItem('user') || '{}');
        }
    }

    // 登录页面的初始化
    if (window.location.pathname === '/' || window.location.pathname.includes('index.html')) {
        initLoginPage();
    }
});

function initLoginPage() {
    const roleBtns = document.querySelectorAll('.role-btn');
    const loginForm = document.getElementById('loginForm');
    let selectedRole = 'student';

    roleBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            roleBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            selectedRole = btn.getAttribute('data-role');
        });
    });
    // 默认选中学生
    document.querySelector('.role-btn[data-role="student"]').classList.add('active');

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('name').value;
        const studentId = document.getElementById('studentId').value;
        const password = document.getElementById('password').value;

        try {
            const res = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ studentId, password, role: selectedRole, name })
            });
            const data = await res.json();
            if (res.ok) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify({ name: data.name, studentId: data.studentId, role: data.role }));
                // 跳转到对应角色页面
                let rolePage = '';
                switch (data.role) {
                    case 'student': rolePage = 'student.html'; break;
                    case 'classrep': rolePage = 'classrep.html'; break;
                    case 'admin': rolePage = 'admin.html'; break;
                    case 'superadmin': rolePage = 'superadmin.html'; break;
                    default: rolePage = 'index.html';
                }
                window.location.href = rolePage;
            } else {
                document.getElementById('errorMsg').innerText = data.error || '登录失败';
            }
        } catch (err) {
            document.getElementById('errorMsg').innerText = '网络错误，请检查服务器是否运行';
        }
    });
}

// 通用请求函数（修复版：仅 401 跳转）
async function apiRequest(url, options = {}) {
    const token = localStorage.getItem('token');
    const headers = {
        'Content-Type': 'application/json',
        ...options.headers,
    };
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }
    const response = await fetch(url, { ...options, headers });
    // 只有 401（未登录/token过期）才跳转到登录页
    if (response.status === 401) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/';
        return null;
    }
    // 其他状态码（包括 403）正常返回 response，由调用方处理错误提示
    return response;
}

// 退出登录
function logout() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/';
}

// 显示提示消息
function showMessage(elementId, msg, isError = true) {
    const el = document.getElementById(elementId);
    if (el) {
        el.innerText = msg;
        el.className = isError ? 'error' : 'success';
        setTimeout(() => { el.innerText = ''; }, 3000);
    }
}